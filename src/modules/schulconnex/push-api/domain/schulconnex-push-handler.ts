import { EntityManager, RequestContext } from '@mikro-orm/core';
import { EnsureRequestContext } from '@mikro-orm/decorators/legacy';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mutex } from 'async-mutex';

import { EventHandler } from '../../../../core/eventbus/decorators/event-handler.decorator.js';
import { KafkaEventHandler } from '../../../../core/eventbus/decorators/kafka-event-handler.decorator.js';
import { KafkaEventService } from '../../../../core/eventbus/services/kafka-event.service.js';
import { ClassLogger } from '../../../../core/logging/class-logger.js';
import { ServerConfig } from '../../../../shared/config/index.js';
import { KafkaConfig } from '../../../../shared/config/kafka.config.js';
import { SchulconnexConfig } from '../../../../shared/config/schulconnex.config.js';
import { DomainError } from '../../../../shared/error/domain.error.js';
import { SchulconnexPushError } from '../../../../shared/error/schulconnex-push.error.js';
import { EmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/email-microservice-address-changed.event.js';
import { KafkaEmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/kafka-email-microservice-address-changed.event.js';
import { KafkaLocksForPersonChangedEvent } from '../../../../shared/events/kafka-locks-for-person-changed.event.js';
import { KafkaPersonenkontextUpdatedEvent } from '../../../../shared/events/kafka-personenkontext-updated.event.js';
import { KafkaRollenerweiterungCreatedEvent } from '../../../../shared/events/kafka-rollenerweiterung-created.event.js';
import { KafkaRollenerweiterungDeletedEvent } from '../../../../shared/events/kafka-rollenerweiterung-deleted.event.js';
import { KafkaSchulconnexPushPersonReconciliationRequestedEvent } from '../../../../shared/events/kafka-schulconnex-push-person-reconciliation-requested.event.js';
import { LocksForPersonChangedEvent } from '../../../../shared/events/locks-for-person-changed.event.js';
import { PersonenkontextUpdatedEvent } from '../../../../shared/events/personenkontext-updated.event.js';
import { RollenerweiterungCreatedEvent } from '../../../../shared/events/rollenerweiterung-created.event.js';
import { RollenerweiterungDeletedEvent } from '../../../../shared/events/rollenerweiterung-deleted.event.js';
import { SchulconnexPushPersonReconciliationRequestedEvent } from '../../../../shared/events/schulconnex-push-person-reconciliation-requested.event.js';
import { PersonenkontextID, PersonID, ServiceProviderID } from '../../../../shared/types/aggregate-ids.types.js';
import { Err, Ok } from '../../../../shared/util/result.js';
import { EmailAddressStatus } from '../../../email/domain/email-address.js';
import { EmailResolverService } from '../../../email-microservice/domain/email-resolver.service.js';
import { UserLock } from '../../../keycloak-administration/domain/user-lock.js';
import { UserLockRepository } from '../../../keycloak-administration/repository/user-lock.repository.js';
import { PersonEmailResponse } from '../../../person/api/person-email-response.js';
import { Person } from '../../../person/domain/person.js';
import { PersonRepository } from '../../../person/persistence/person.repository.js';
import {
    DBiamPersonenkontextRepo,
    KontextWithOrgaAndRolle,
    PersonWithPersonenkontextIds,
} from '../../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import { SchulconnexPushDeliveryRepo } from '../persistence/schulconnex-push-delivery.repo.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { SchulconnexPushDelivery } from './schulconnex-push-delivery.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';

type EmailSource =
    | {
          type: 'event';
          email: Option<PersonEmailResponse>;
      }
    | {
          type: 'resolver';
      };

/**
 * - `sync`: push Personenkontexte that are not confirmed as delivered yet, delete the ones that lost access
 * - `refresh`: like `sync`, but push all Personenkontexte with access, e.g. because the email or the locks changed
 */
type ReconcileMode = 'sync' | 'refresh';

type PushData = {
    person: Person<true>;
    userLocks: UserLock[];
    email: Option<PersonEmailResponse>;
};

export type KeepAliveFn = () => void;

type RollenerweiterungEvent = RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent;

function toDelivery(
    registry: SchulconnexPushRegistry<true>,
    kontext: KontextWithOrgaAndRolle,
): Omit<SchulconnexPushDelivery, 'confirmed'> {
    return {
        registryId: registry.id,
        personId: kontext.personenkontext.personId,
        personenkontextId: kontext.personenkontext.id,
        organisationId: kontext.personenkontext.organisationId,
        rolleId: kontext.personenkontext.rolleId,
    };
}

/**
 * Merges two keyset pages (sorted ascending, same cursor) into one page of at most `size` distinct person IDs.
 * Using the last returned ID as the next cursor skips none of either source: an ID beyond its own page is greater
 * than all `size` IDs of that page, so it cannot be smaller than the last returned ID.
 * Postgres orders uuids bytewise, which equals comparing their lowercase string representation.
 */
function mergePersonIdPages(first: PersonID[], second: PersonID[], size: number): PersonID[] {
    return [...new Set([...first, ...second])].sort((a: PersonID, b: PersonID) => (a < b ? -1 : 1)).slice(0, size);
}

/**
 * Pushes persons and their Personenkontexte to the registries of the service providers they have access to.
 *
 * Every event reconciles the affected persons: the Personenkontexte that currently grant access to a registry's
 * service provider are compared with the recorded deliveries to that registry. The decision does not depend on the
 * event payload or on the order in which events are consumed, so concurrent changes (e.g. a Personenkontext and the
 * Rollenerweiterung granting it being deleted before either event is processed) cannot leave stale data behind.
 */
@Injectable()
export class SchulconnexPushHandler {
    private readonly personUpdateMutexes: Map<PersonID, Mutex> = new Map();

    private readonly maxBatchSize: number;

    private readonly kafkaEnabled: boolean;

    public constructor(
        private readonly logger: ClassLogger,
        private readonly registryRepo: SchulconnexPushRegistryRepo,
        private readonly deliveryRepo: SchulconnexPushDeliveryRepo,
        private readonly personRepo: PersonRepository,
        private readonly personenkontextRepo: DBiamPersonenkontextRepo,
        private readonly userLockRepo: UserLockRepository,
        private readonly emailResolverService: EmailResolverService,
        private readonly adapter: SchulconnexPushAdapter,
        private readonly kafkaEventService: KafkaEventService,
        private readonly em: EntityManager,
        configService: ConfigService<ServerConfig>,
    ) {
        this.maxBatchSize = configService.getOrThrow<SchulconnexConfig>('SCHULCONNEX').PUSH_MAX_BATCH_SIZE;
        this.kafkaEnabled = configService.getOrThrow<KafkaConfig>('KAFKA').ENABLED;
    }

    /**
     * Requested per person by Rollenerweiterung events. Consumed from the same Kafka partition as all other events of
     * the person, so reconciliations of a person never overlap across pods.
     */
    @KafkaEventHandler(KafkaSchulconnexPushPersonReconciliationRequestedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handlePersonReconciliationRequested(
        event: SchulconnexPushPersonReconciliationRequestedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string =
            `[EventID: ${event.eventID}] Schulconnex push for person ${event.personId} ` +
            `(sp ${event.serviceProviderId})`;

        this.logger.info(`${logPrefix}: Received SchulconnexPushPersonReconciliationRequestedEvent`);

        const registries: SchulconnexPushRegistry<true>[] = await this.findRegistries(event.serviceProviderId);

        if (registries.length === 0) {
            return Ok();
        }

        return this.reconcilePerson(event.personId, registries, logPrefix, 'sync', { type: 'resolver' }, keepAlive);
    }

    @EventHandler(PersonenkontextUpdatedEvent)
    @KafkaEventHandler(KafkaPersonenkontextUpdatedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handlePersonenkontextUpdatedEvent(
        event: PersonenkontextUpdatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        this.logger.info(
            `[EventID: ${event.eventID}] Received PersonenkontextUpdatedEvent for person ${event.person.id}`,
        );

        return this.reconcilePersonWithAllRegistries(
            event.person.id,
            event.eventID,
            'sync',
            { type: 'resolver' },
            keepAlive,
        );
    }

    @KafkaEventHandler(KafkaEmailMicroserviceAddressChangedEvent)
    @EventHandler(EmailMicroserviceAddressChangedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleEmailAddressChanged(
        event: EmailMicroserviceAddressChangedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        this.logger.info(
            `[EventID: ${event.eventID}] Received EmailMicroserviceAddressChangedEvent for person ${event.personId}`,
        );

        const email: Option<PersonEmailResponse> = event.newPrimaryAddress
            ? new PersonEmailResponse(EmailAddressStatus.ENABLED, event.newPrimaryAddress)
            : undefined;

        // Do not fall back to the resolver: undefined indicates that the primary email was removed and must stay removed
        return this.reconcilePersonWithAllRegistries(
            event.personId,
            event.eventID,
            'refresh',
            { type: 'event', email },
            keepAlive,
        );
    }

    @KafkaEventHandler(KafkaLocksForPersonChangedEvent)
    @EventHandler(LocksForPersonChangedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleLocksForPersonChanged(
        event: LocksForPersonChangedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        this.logger.info(
            `[EventID: ${event.eventID}] Received LocksForPersonChangedEvent for person ${event.personId}`,
        );

        return this.reconcilePersonWithAllRegistries(
            event.personId,
            event.eventID,
            'refresh',
            { type: 'resolver' },
            keepAlive,
        );
    }

    /** Persons holding the rolle at the organisation (or below it) may gain access */
    @KafkaEventHandler(KafkaRollenerweiterungCreatedEvent)
    @EventHandler(RollenerweiterungCreatedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleRollenerweiterungCreatedEvent(
        event: RollenerweiterungCreatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        return this.handleRollenerweiterungEvent(
            event,
            async (_: SchulconnexPushRegistry<true>[], afterPersonId?: PersonID): Promise<PersonID[]> => {
                const batch: PersonWithPersonenkontextIds[] =
                    await this.personenkontextRepo.findNonKlassenKontexteWithRolleInOrganisationTree(
                        event.organisationId,
                        event.rolleId,
                        this.maxBatchSize,
                        afterPersonId,
                    );

                return batch.map((affected: PersonWithPersonenkontextIds) => affected.personId);
            },
            keepAlive,
        );
    }

    /**
     * Persons holding the rolle at the organisation (or below it) or with deliveries for it may lose access:
     * - the deliveries cover Personenkontexte that have already been deleted as well
     * - the current Personenkontexte cover reconciliations that are still running and have not recorded their
     *   deliveries yet; reconciling the person again waits for them
     */
    @KafkaEventHandler(KafkaRollenerweiterungDeletedEvent)
    @EventHandler(RollenerweiterungDeletedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleRollenerweiterungDeletedEvent(
        event: RollenerweiterungDeletedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        return this.handleRollenerweiterungEvent(
            event,
            async (registries: SchulconnexPushRegistry<true>[], afterPersonId?: PersonID): Promise<PersonID[]> => {
                const [holders, delivered]: [PersonWithPersonenkontextIds[], PersonID[]] = await Promise.all([
                    this.personenkontextRepo.findNonKlassenKontexteWithRolleInOrganisationTree(
                        event.organisationId,
                        event.rolleId,
                        this.maxBatchSize,
                        afterPersonId,
                    ),
                    this.deliveryRepo.findPersonIdsWithRolleInOrganisationTree(
                        registries.map((registry: SchulconnexPushRegistry<true>) => registry.id),
                        event.organisationId,
                        event.rolleId,
                        this.maxBatchSize,
                        afterPersonId,
                    ),
                ]);

                return mergePersonIdPages(
                    holders.map((holder: PersonWithPersonenkontextIds) => holder.personId),
                    delivered,
                    this.maxBatchSize,
                );
            },
            keepAlive,
        );
    }

    private async handleRollenerweiterungEvent(
        event: RollenerweiterungEvent,
        findAffectedPersonIds: (
            registries: SchulconnexPushRegistry<true>[],
            afterPersonId?: PersonID,
        ) => Promise<PersonID[]>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string =
            `[EventID: ${event.eventID}] Schulconnex push for ${event.constructor.name} ` +
            `(orga ${event.organisationId}, rolle ${event.rolleId}, sp ${event.serviceProviderId})`;

        this.logger.info(`${logPrefix}: Received event`);

        const registries: SchulconnexPushRegistry<true>[] = await this.findRegistries(event.serviceProviderId);

        if (registries.length === 0) {
            return Ok();
        }

        const failures: unknown[] = [];
        let afterPersonId: PersonID | undefined;
        let batch: PersonID[];

        do {
            // eslint-disable-next-line no-await-in-loop
            batch = await findAffectedPersonIds(registries, afterPersonId);

            if (this.kafkaEnabled) {
                // eslint-disable-next-line no-await-in-loop
                const published: Result<void, DomainError> = await this.requestReconciliations(
                    batch,
                    event.serviceProviderId,
                );
                keepAlive?.();

                // Failing the event retries it through the DLQ; requests already published are idempotent
                if (!published.ok) {
                    return Err(new SchulconnexPushError(`${logPrefix} failed`, [published.error]));
                }
            } else {
                // eslint-disable-next-line no-await-in-loop
                failures.push(...(await this.reconcileAffectedPersons(batch, registries, logPrefix, keepAlive)));
            }

            afterPersonId = batch.at(-1);
        } while (batch.length >= this.maxBatchSize);

        this.logger.info(`${logPrefix}: Processed event`);

        return failures.length > 0 ? Err(new SchulconnexPushError(`${logPrefix} failed`, failures)) : Ok();
    }

    private async findRegistries(serviceProviderId: ServiceProviderID): Promise<SchulconnexPushRegistry<true>[]> {
        return (await this.registryRepo.findAll()).filter(
            (registry: SchulconnexPushRegistry<true>) => registry.serviceProviderId === serviceProviderId,
        );
    }

    /** Hands the persons over to the person-keyed topic, so their reconciliation is serialized with their other events */
    private requestReconciliations(
        personIds: PersonID[],
        serviceProviderId: ServiceProviderID,
    ): Promise<Result<void, DomainError>> {
        if (personIds.length === 0) {
            return Promise.resolve(Ok());
        }

        return this.kafkaEventService.publishMultiple(
            personIds.map(
                (personId: PersonID) =>
                    new KafkaSchulconnexPushPersonReconciliationRequestedEvent(personId, serviceProviderId),
            ),
        );
    }

    /**
     * Without Kafka, events are handled in-process and in parallel, so the persons are reconciled directly and
     * sequentially. Each person gets an isolated ORM context, so the identity map does not grow across the fan-out.
     */
    private async reconcileAffectedPersons(
        personIds: PersonID[],
        registries: SchulconnexPushRegistry<true>[],
        logPrefix: string,
        keepAlive?: KeepAliveFn,
    ): Promise<unknown[]> {
        const failures: unknown[] = [];

        for (const personId of personIds) {
            // eslint-disable-next-line no-await-in-loop
            const error: unknown = await RequestContext.create(
                this.em,
                (): Promise<unknown> => this.reconcileAffectedPerson(personId, registries, logPrefix, keepAlive),
            );

            if (error !== undefined) {
                failures.push(error);
            }
        }

        return failures;
    }

    /** Returns the error if reconciling failed for the person, so the remaining persons can still be processed */
    private async reconcileAffectedPerson(
        personId: PersonID,
        registries: SchulconnexPushRegistry<true>[],
        logPrefix: string,
        keepAlive?: KeepAliveFn,
    ): Promise<unknown> {
        const result: Result<void, DomainError> = await this.reconcilePerson(
            personId,
            registries,
            `${logPrefix}: person ${personId}`,
            'sync',
            { type: 'resolver' },
            keepAlive,
        );

        keepAlive?.();

        return result.ok ? undefined : result.error;
    }

    private async reconcilePersonWithAllRegistries(
        personId: PersonID,
        eventId: string,
        mode: ReconcileMode,
        emailSource: EmailSource,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const registries: SchulconnexPushRegistry<true>[] = await this.registryRepo.findAll();

        if (registries.length === 0) {
            return Ok();
        }

        return this.reconcilePerson(
            personId,
            registries,
            `[EventID: ${eventId}] Schulconnex push for person ${personId}`,
            mode,
            emailSource,
            keepAlive,
        );
    }

    private async reconcilePerson(
        personId: PersonID,
        registries: SchulconnexPushRegistry<true>[],
        logPrefix: string,
        mode: ReconcileMode,
        emailSource: EmailSource,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        return this.runExclusiveForPerson(personId, async (): Promise<Result<void, DomainError>> => {
            let pushData: Promise<Result<PushData, DomainError>> | undefined;
            const loadPushData = (): Promise<Result<PushData, DomainError>> =>
                (pushData ??= this.loadPushData(personId, emailSource));

            const results: PromiseSettledResult<Result<void, DomainError>>[] = await Promise.allSettled(
                registries.map(
                    (registry: SchulconnexPushRegistry<true>): Promise<Result<void, DomainError>> =>
                        this.reconcileRegistry(personId, registry, mode, loadPushData, keepAlive),
                ),
            );

            const failures: unknown[] = this.collectAndLogFailures(results, registries, logPrefix);

            return failures.length > 0 ? Err(new SchulconnexPushError(`${logPrefix} failed`, failures)) : Ok();
        });
    }

    private async reconcileRegistry(
        personId: PersonID,
        registry: SchulconnexPushRegistry<true>,
        mode: ReconcileMode,
        loadPushData: () => Promise<Result<PushData, DomainError>>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const [desired, deliveries]: [KontextWithOrgaAndRolle[], SchulconnexPushDelivery[]] = await Promise.all([
            this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                personId,
                registry.serviceProviderId,
            ),
            this.deliveryRepo.findByRegistryAndPerson(registry.id, personId),
        ]);

        const confirmedIds: Set<PersonenkontextID> = new Set(
            deliveries
                .filter((delivery: SchulconnexPushDelivery) => delivery.confirmed)
                .map((delivery: SchulconnexPushDelivery) => delivery.personenkontextId),
        );
        const toUpsert: KontextWithOrgaAndRolle[] =
            mode === 'refresh'
                ? desired
                : desired.filter((kontext: KontextWithOrgaAndRolle) => !confirmedIds.has(kontext.personenkontext.id));

        if (toUpsert.length > 0) {
            const upsertResult: Result<void, DomainError> = await this.upsertKontexte(
                registry,
                toUpsert,
                confirmedIds.size === 0,
                loadPushData,
                keepAlive,
            );

            if (!upsertResult.ok) {
                return upsertResult;
            }
        }

        const desiredIds: Set<PersonenkontextID> = new Set(
            desired.map((kontext: KontextWithOrgaAndRolle) => kontext.personenkontext.id),
        );
        const stale: PersonenkontextID[] = deliveries
            .map((delivery: SchulconnexPushDelivery) => delivery.personenkontextId)
            .filter((id: PersonenkontextID) => !desiredIds.has(id));

        return this.deleteStaleKontexte(personId, registry, stale, desired.length === 0, keepAlive);
    }

    private async upsertKontexte(
        registry: SchulconnexPushRegistry<true>,
        kontexte: KontextWithOrgaAndRolle[],
        upsertPerson: boolean,
        loadPushData: () => Promise<Result<PushData, DomainError>>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        // Recorded before loading the push data and pushing: a concurrent Rollenerweiterung deletion then finds the person,
        // and Personenkontexte are deleted later even if the push fails after reaching the target
        await this.deliveryRepo.addPending(
            kontexte.map((kontext: KontextWithOrgaAndRolle) => toDelivery(registry, kontext)),
        );

        const data: Result<PushData, DomainError> = await loadPushData();

        if (!data.ok) {
            return data;
        }

        if (upsertPerson) {
            const result: Result<void, DomainError> = await this.adapter.upsertPerson(registry, data.value.person);
            keepAlive?.();
            if (!result.ok) {
                return result;
            }
        }

        for (const kontext of kontexte) {
            // eslint-disable-next-line no-await-in-loop
            const result: Result<void, DomainError> = await this.adapter.upsertPersonenkontext(
                registry,
                kontext,
                data.value.userLocks,
                data.value.email,
            );
            keepAlive?.();
            if (!result.ok) {
                return result;
            }

            // eslint-disable-next-line no-await-in-loop
            await this.deliveryRepo.confirm(toDelivery(registry, kontext));
        }

        return Ok();
    }

    /**
     * The deliveries are marked pending before anything is deleted, so they never claim a Personenkontext to be in the
     * target system when it may already be gone (e.g. the process stops between the deletion and the database write).
     * If such a Personenkontext grants access again, it is pushed again together with the person.
     * Deliveries are only removed after the target system accepted the deletion. When no Personenkontext is left, the
     * person is deleted as well and the deliveries are kept until then, so a failed person deletion is retried.
     */
    private async deleteStaleKontexte(
        personId: PersonID,
        registry: SchulconnexPushRegistry<true>,
        stale: PersonenkontextID[],
        deletePerson: boolean,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        if (stale.length === 0) {
            return Ok();
        }

        await this.deliveryRepo.markPending(registry.id, stale);

        for (const personenkontextId of stale) {
            // eslint-disable-next-line no-await-in-loop
            const result: Result<void, DomainError> = await this.adapter.deletePersonenkontext(
                registry,
                personId,
                personenkontextId,
            );
            keepAlive?.();
            if (!result.ok) {
                return result;
            }

            if (!deletePerson) {
                // eslint-disable-next-line no-await-in-loop
                await this.deliveryRepo.remove(registry.id, [personenkontextId]);
            }
        }

        if (deletePerson) {
            const result: Result<void, DomainError> = await this.adapter.deletePerson(registry, personId);
            keepAlive?.();
            if (!result.ok) {
                return result;
            }

            await this.deliveryRepo.remove(registry.id, stale);
        }

        return Ok();
    }

    private collectAndLogFailures(
        results: PromiseSettledResult<Result<void, DomainError>>[],
        registries: SchulconnexPushRegistry<true>[],
        logPrefix: string,
    ): unknown[] {
        const failures: unknown[] = [];

        results.forEach((result: PromiseSettledResult<Result<void, DomainError>>, index: number): void => {
            let error: unknown;

            if (result.status === 'rejected') {
                error = result.reason;
            } else if (!result.value.ok) {
                error = result.value.error;
            } else {
                return;
            }

            failures.push(error);

            this.logger.logUnknownAsError(`${logPrefix}: Registry ${registries[index]?.id} failed`, error);
        });

        return failures;
    }

    private async loadPushData(personId: PersonID, emailSource: EmailSource): Promise<Result<PushData, DomainError>> {
        const [person, userLocks, email]: [
            Option<Person<true>>,
            UserLock[],
            Result<Option<PersonEmailResponse>, DomainError>,
        ] = await Promise.all([
            this.personRepo.findById(personId),
            this.userLockRepo.findByPersonId(personId),
            this.loadEmail(personId, emailSource),
        ]);

        if (!person) {
            return Err(new SchulconnexPushError(`Person ${personId} not found`));
        }

        if (!email.ok) {
            return email;
        }

        return Ok({ person, userLocks, email: email.value });
    }

    private async loadEmail(
        personId: PersonID,
        emailSource: EmailSource,
    ): Promise<Result<Option<PersonEmailResponse>, DomainError>> {
        if (emailSource.type === 'event') {
            return Ok(emailSource.email);
        }

        const emails: Result<
            Map<PersonID, Option<PersonEmailResponse>>,
            DomainError
        > = await this.emailResolverService.findEmailsBySpshPersons([personId]);

        return emails.ok ? Ok(emails.value.get(personId)) : emails;
    }

    private async runExclusiveForPerson(
        personId: PersonID,
        operation: () => Promise<Result<void, DomainError>>,
    ): Promise<Result<void, DomainError>> {
        const mutex: Mutex = this.personUpdateMutexes.get(personId) ?? new Mutex();

        this.personUpdateMutexes.set(personId, mutex);

        try {
            return await mutex.runExclusive(operation);
        } finally {
            if (this.personUpdateMutexes.get(personId) === mutex && !mutex.isLocked()) {
                this.personUpdateMutexes.delete(personId);
            }
        }
    }
}
