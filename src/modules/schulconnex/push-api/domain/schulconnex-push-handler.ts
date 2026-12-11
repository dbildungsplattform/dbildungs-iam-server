import { EntityManager, RequestContext } from '@mikro-orm/core';
import { EnsureRequestContext } from '@mikro-orm/decorators/legacy';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mutex } from 'async-mutex';

import { EventHandler } from '../../../../core/eventbus/decorators/event-handler.decorator.js';
import { KafkaEventHandler } from '../../../../core/eventbus/decorators/kafka-event-handler.decorator.js';
import { ClassLogger } from '../../../../core/logging/class-logger.js';
import { ServerConfig } from '../../../../shared/config/index.js';
import { SchulconnexConfig } from '../../../../shared/config/schulconnex.config.js';
import { DomainError } from '../../../../shared/error/domain.error.js';
import { SchulconnexPushError } from '../../../../shared/error/schulconnex-push.error.js';
import { EmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/email-microservice-address-changed.event.js';
import { KafkaEmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/kafka-email-microservice-address-changed.event.js';
import { KafkaLocksForPersonChangedEvent } from '../../../../shared/events/kafka-locks-for-person-changed.event.js';
import { KafkaPersonRenamedEvent } from '../../../../shared/events/kafka-person-renamed-event.js';
import { KafkaPersonenkontextUpdatedEvent } from '../../../../shared/events/kafka-personenkontext-updated.event.js';
import { KafkaRollenerweiterungCreatedEvent } from '../../../../shared/events/kafka-rollenerweiterung-created.event.js';
import { KafkaRollenerweiterungDeletedEvent } from '../../../../shared/events/kafka-rollenerweiterung-deleted.event.js';
import { LocksForPersonChangedEvent } from '../../../../shared/events/locks-for-person-changed.event.js';
import { PersonRenamedEvent } from '../../../../shared/events/person-renamed-event.js';
import { PersonenkontextEventKontextData } from '../../../../shared/events/personenkontext-event.types.js';
import { PersonenkontextUpdatedEvent } from '../../../../shared/events/personenkontext-updated.event.js';
import { RollenerweiterungCreatedEvent } from '../../../../shared/events/rollenerweiterung-created.event.js';
import { RollenerweiterungDeletedEvent } from '../../../../shared/events/rollenerweiterung-deleted.event.js';
import { PersonenkontextID, PersonID, ServiceProviderID } from '../../../../shared/types/aggregate-ids.types.js';
import { Err, Ok } from '../../../../shared/util/result.js';
import { EmailAddressStatus } from '../../../email/domain/email-address.js';
import { EmailResolverService } from '../../../email-resolver/domain/email-resolver.service.js';
import { UserLock } from '../../../keycloak-administration/domain/user-lock.js';
import { UserLockRepository } from '../../../keycloak-administration/repository/user-lock.repository.js';
import { OrganisationsTyp } from '../../../organisation/domain/organisation.enums.js';
import { PersonEmailResponse } from '../../../person/api/person-email-response.js';
import { Person } from '../../../person/domain/person.js';
import { PersonRepository } from '../../../person/persistence/person.repository.js';
import {
    DBiamPersonenkontextRepo,
    KontextWithOrgaAndRolle,
    PersonWithPersonenkontextIds,
} from '../../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';

type EmailSource =
    | {
          type: 'event';
          email: Option<PersonEmailResponse>;
      }
    | {
          type: 'resolver';
          /**
           * - `fail`: the push fails, so the event can be retried
           * - `omit`: the push continues without email, e.g. for locks, which take precedence over the email
           */
          onFailure: 'fail' | 'omit';
      };

type PushData = {
    person: Person<true>;
    userLocks: UserLock[];
    email: Option<PersonEmailResponse>;
};

/**
 * What changed for a person at one registry:
 * - `upsert`: Personenkontexte to push if they currently grant access; `all` pushes every one of them
 *   without the person itself (e.g. the email or the locks changed)
 * - `removed`: Personenkontexte to delete if they no longer grant access
 */
type RegistryChange = {
    upsert: 'all' | PersonenkontextID[];
    removed: PersonenkontextID[];
};

export type KeepAliveFn = () => void;

type RollenerweiterungEvent = RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent;

type RollenerweiterungChange = 'created' | 'deleted';

/**
 * Pushes persons and their Personenkontexte to the registries of the service providers they have access to.
 *
 * The push is best effort: every event pushes or deletes what it changed, based on the current state and the
 * service providers recorded in the event at its creation. Deviations caused by failed pushes or by concurrently
 * processed events are corrected by the nightly full synchronisation of the target systems (Schulconnex pull).
 */
@Injectable()
export class SchulconnexPushHandler {
    private readonly personUpdateMutexes: Map<PersonID, Mutex> = new Map();

    private readonly maxBatchSize: number;

    public constructor(
        private readonly logger: ClassLogger,
        private readonly registryRepo: SchulconnexPushRegistryRepo,
        private readonly personRepo: PersonRepository,
        private readonly personenkontextRepo: DBiamPersonenkontextRepo,
        private readonly userLockRepo: UserLockRepository,
        private readonly emailResolverService: EmailResolverService,
        private readonly adapter: SchulconnexPushAdapter,
        private readonly em: EntityManager,
        configService: ConfigService<ServerConfig>,
    ) {
        this.maxBatchSize = configService.getOrThrow<SchulconnexConfig>('SCHULCONNEX').PUSH_MAX_BATCH_SIZE;
    }

    @EventHandler(PersonRenamedEvent)
    @KafkaEventHandler(KafkaPersonRenamedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handlePersonRenamedEvent(
        event: PersonRenamedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string = `[EventID: ${event.eventID}] ` + `Schulconnex push for person ${event.personId}`;

        this.logger.info(`${logPrefix}: Received PersonRenamedEvent`);

        return this.runExclusiveForPerson(event.personId, () =>
            this.updatePersonExclusive(event.personId, event.eventID, keepAlive),
        );
    }

    /**
     * New Personenkontexte are pushed if they grant access. Removed ones are routed by the service providers they
     * granted when the event was created, as the Rolle or Rollenerweiterung granting them may already be gone.
     */
    @EventHandler(PersonenkontextUpdatedEvent)
    @KafkaEventHandler(KafkaPersonenkontextUpdatedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handlePersonenkontextUpdatedEvent(
        event: PersonenkontextUpdatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string = `[EventID: ${event.eventID}] Schulconnex push for person ${event.person.id}`;

        this.logger.info(`${logPrefix}: Received PersonenkontextUpdatedEvent`);

        const registries: SchulconnexPushRegistry<true>[] = await this.registryRepo.findAll();
        const changes: Map<SchulconnexPushRegistry<true>, RegistryChange> = new Map();

        for (const registry of registries) {
            const grants: (kontext: PersonenkontextEventKontextData) => boolean = (
                kontext: PersonenkontextEventKontextData,
            ): boolean => kontext.serviceProviderIds?.includes(registry.serviceProviderId) === true;
            // Without recorded service providers (events from before they were added) the current state decides
            const upsert: PersonenkontextID[] = event.newKontexte
                .filter((kontext: PersonenkontextEventKontextData) => !kontext.serviceProviderIds || grants(kontext))
                .map((kontext: PersonenkontextEventKontextData) => kontext.id);
            // Klassen are never pushed, so their removal must not cause deletions either
            const removed: PersonenkontextID[] = event.removedKontexte
                .filter(
                    (kontext: PersonenkontextEventKontextData) =>
                        kontext.orgaTyp !== OrganisationsTyp.KLASSE && grants(kontext),
                )
                .map((kontext: PersonenkontextEventKontextData) => kontext.id);

            if (upsert.length > 0 || removed.length > 0) {
                changes.set(registry, { upsert, removed });
            }
        }

        return this.pushChanges(
            event.person.id,
            changes,
            logPrefix,
            { type: 'resolver', onFailure: 'fail' },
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
        return this.refreshPerson(event.personId, event.eventID, { type: 'event', email }, keepAlive);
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

        // The lock must reach the target system even without email: an unlocked account is worse than a missing email
        return this.refreshPerson(event.personId, event.eventID, { type: 'resolver', onFailure: 'omit' }, keepAlive);
    }

    /** Persons holding the rolle at the organisation (or below it) may gain access through the affected Personenkontexte */
    @KafkaEventHandler(KafkaRollenerweiterungCreatedEvent)
    @EventHandler(RollenerweiterungCreatedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleRollenerweiterungCreatedEvent(
        event: RollenerweiterungCreatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        return this.handleRollenerweiterungEvent(event, 'created', keepAlive);
    }

    /**
     * Persons holding the rolle at the organisation (or below it) may lose access through the affected
     * Personenkontexte. They are taken from the event, captured before the Rollenerweiterung was deleted, so
     * Personenkontexte deleted meanwhile are deleted in the target system as well. Events without them (created
     * before they were added) fall back to the current Personenkontexte.
     */
    @KafkaEventHandler(KafkaRollenerweiterungDeletedEvent)
    @EventHandler(RollenerweiterungDeletedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleRollenerweiterungDeletedEvent(
        event: RollenerweiterungDeletedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        return this.handleRollenerweiterungEvent(event, 'deleted', keepAlive);
    }

    private async handleRollenerweiterungEvent(
        event: RollenerweiterungEvent,
        rollenerweiterungChange: RollenerweiterungChange,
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
        const captured: Option<PersonWithPersonenkontextIds[]> =
            event instanceof RollenerweiterungDeletedEvent ? event.affected : undefined;

        if (captured) {
            failures.push(
                ...(await this.pushAffectedPersons(
                    captured,
                    rollenerweiterungChange,
                    registries,
                    logPrefix,
                    keepAlive,
                )),
            );
        } else {
            let afterPersonId: PersonID | undefined;
            let batch: PersonWithPersonenkontextIds[];

            do {
                // eslint-disable-next-line no-await-in-loop
                batch = await this.personenkontextRepo.findNonKlassenKontexteWithRolleInOrganisationTree(
                    event.organisationId,
                    event.rolleId,
                    this.maxBatchSize,
                    afterPersonId,
                );
                failures.push(
                    // eslint-disable-next-line no-await-in-loop
                    ...(await this.pushAffectedPersons(
                        batch,
                        rollenerweiterungChange,
                        registries,
                        logPrefix,
                        keepAlive,
                    )),
                );
                afterPersonId = batch.at(-1)?.personId;
            } while (batch.length >= this.maxBatchSize);
        }

        this.logger.info(`${logPrefix}: Processed event`);

        return failures.length > 0 ? Err(new SchulconnexPushError(`${logPrefix} failed`, failures)) : Ok();
    }

    /** Returns the failures, so the remaining persons are still processed */
    private async pushAffectedPersons(
        affectedPersons: PersonWithPersonenkontextIds[],
        rollenerweiterungChange: RollenerweiterungChange,
        registries: SchulconnexPushRegistry<true>[],
        logPrefix: string,
        keepAlive?: KeepAliveFn,
    ): Promise<unknown[]> {
        const failures: unknown[] = [];

        for (const affected of affectedPersons) {
            // Created: the affected Personenkontexte may grant access now. Deleted: they may have lost it.
            const change: RegistryChange =
                rollenerweiterungChange === 'created'
                    ? { upsert: affected.personenkontextIds, removed: [] }
                    : { upsert: [], removed: affected.personenkontextIds };
            const changes: Map<SchulconnexPushRegistry<true>, RegistryChange> = new Map(
                registries.map((registry: SchulconnexPushRegistry<true>) => [registry, change]),
            );

            // Isolated ORM context per person, so the identity map does not grow across the whole fan-out
            // eslint-disable-next-line no-await-in-loop
            const result: Result<void, DomainError> = await RequestContext.create(
                this.em,
                (): Promise<Result<void, DomainError>> =>
                    this.pushChanges(
                        affected.personId,
                        changes,
                        `${logPrefix}: person ${affected.personId}`,
                        { type: 'resolver', onFailure: 'fail' },
                        keepAlive,
                    ),
            );
            keepAlive?.();

            if (!result.ok) {
                failures.push(result.error);
            }
        }

        return failures;
    }

    private async findRegistries(serviceProviderId: ServiceProviderID): Promise<SchulconnexPushRegistry<true>[]> {
        return (await this.registryRepo.findAll()).filter(
            (registry: SchulconnexPushRegistry<true>) => registry.serviceProviderId === serviceProviderId,
        );
    }

    /** Pushes all Personenkontexte with access again, e.g. because their email or locks changed */
    private async refreshPerson(
        personId: PersonID,
        eventId: string,
        emailSource: EmailSource,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const registries: SchulconnexPushRegistry<true>[] = await this.registryRepo.findAll();
        const changes: Map<SchulconnexPushRegistry<true>, RegistryChange> = new Map(
            registries.map((registry: SchulconnexPushRegistry<true>) => [registry, { upsert: 'all', removed: [] }]),
        );

        return this.pushChanges(
            personId,
            changes,
            `[EventID: ${eventId}] Schulconnex push for person ${personId}`,
            emailSource,
            keepAlive,
        );
    }

    private async pushChanges(
        personId: PersonID,
        changes: Map<SchulconnexPushRegistry<true>, RegistryChange>,
        logPrefix: string,
        emailSource: EmailSource,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        if (changes.size === 0) {
            return Ok();
        }

        return this.runExclusiveForPerson(personId, async (): Promise<Result<void, DomainError>> => {
            let pushData: Promise<Result<PushData, DomainError>> | undefined;
            const loadPushData = (): Promise<Result<PushData, DomainError>> =>
                (pushData ??= this.loadPushData(personId, emailSource));

            const registries: SchulconnexPushRegistry<true>[] = [...changes.keys()];
            const results: PromiseSettledResult<Result<void, DomainError>>[] = await Promise.allSettled(
                registries.map(
                    (registry: SchulconnexPushRegistry<true>): Promise<Result<void, DomainError>> =>
                        this.pushChangeToRegistry(personId, registry, changes.get(registry)!, loadPushData, keepAlive),
                ),
            );

            const failures: unknown[] = this.collectAndLogFailures(results, registries, logPrefix);

            return failures.length > 0 ? Err(new SchulconnexPushError(`${logPrefix} failed`, failures)) : Ok();
        });
    }

    /**
     * The person is pushed before its Personenkontexte, as it may be unknown to the target system (upserts are
     * idempotent). It is deleted when a removed Personenkontext was its last one with access.
     * Personenkontexte are handled independently: a failing one does not prevent pushing or deleting the others.
     */
    private async pushChangeToRegistry(
        personId: PersonID,
        registry: SchulconnexPushRegistry<true>,
        change: RegistryChange,
        loadPushData: () => Promise<Result<PushData, DomainError>>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const current: KontextWithOrgaAndRolle[] =
            await this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                personId,
                registry.serviceProviderId,
            );
        const currentIds: Set<PersonenkontextID> = new Set(
            current.map((kontext: KontextWithOrgaAndRolle) => kontext.personenkontext.id),
        );

        const upsertIds: Set<PersonenkontextID> | 'all' = change.upsert === 'all' ? 'all' : new Set(change.upsert);
        const toUpsert: KontextWithOrgaAndRolle[] =
            upsertIds === 'all'
                ? current
                : current.filter((kontext: KontextWithOrgaAndRolle) => upsertIds.has(kontext.personenkontext.id));
        const toDelete: PersonenkontextID[] = change.removed.filter((id: PersonenkontextID) => !currentIds.has(id));

        const errors: DomainError[] = [
            ...(await this.upsertKontexte(registry, toUpsert, change.upsert !== 'all', loadPushData, keepAlive)),
            ...(await this.deleteKontexte(personId, registry, toDelete, current.length === 0, keepAlive)),
        ];

        if (errors.length === 0) {
            return Ok();
        }

        return Err(
            errors.length === 1
                ? errors[0]!
                : new SchulconnexPushError(`Push for person ${personId} to registry ${registry.id} failed`, errors),
        );
    }

    /** Returns the errors; without the person in the target system, its Personenkontexte are not pushed */
    private async upsertKontexte(
        registry: SchulconnexPushRegistry<true>,
        kontexte: KontextWithOrgaAndRolle[],
        upsertPerson: boolean,
        loadPushData: () => Promise<Result<PushData, DomainError>>,
        keepAlive?: KeepAliveFn,
    ): Promise<DomainError[]> {
        if (kontexte.length === 0) {
            return [];
        }

        const data: Result<PushData, DomainError> = await loadPushData();

        if (!data.ok) {
            return [data.error];
        }

        if (upsertPerson) {
            const result: Result<void, DomainError> = await this.adapter.upsertPerson(registry, data.value.person);
            keepAlive?.();
            if (!result.ok) {
                return [result.error];
            }
        }

        const errors: DomainError[] = [];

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
                errors.push(result.error);
                this.logger.logUnknownAsError(
                    `Could not push Personenkontext ${kontext.personenkontext.id} to registry ${registry.id}`,
                    result.error,
                );
            }
        }

        return errors;
    }

    /** Returns the errors; the person is only deleted if all its Personenkontexte were deleted */
    private async deleteKontexte(
        personId: PersonID,
        registry: SchulconnexPushRegistry<true>,
        kontextIds: PersonenkontextID[],
        deletePerson: boolean,
        keepAlive?: KeepAliveFn,
    ): Promise<DomainError[]> {
        if (kontextIds.length === 0) {
            return [];
        }

        const errors: DomainError[] = [];

        for (const personenkontextId of kontextIds) {
            // eslint-disable-next-line no-await-in-loop
            const result: Result<void, DomainError> = await this.adapter.deletePersonenkontext(
                registry,
                personId,
                personenkontextId,
            );
            keepAlive?.();
            if (!result.ok) {
                errors.push(result.error);
                this.logger.logUnknownAsError(
                    `Could not delete Personenkontext ${personenkontextId} from registry ${registry.id}`,
                    result.error,
                );
            }
        }

        if (!deletePerson || errors.length > 0) {
            return errors;
        }

        const result: Result<void, DomainError> = await this.adapter.deletePerson(registry, personId);
        keepAlive?.();

        return result.ok ? [] : [result.error];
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

    private async updatePersonExclusive(
        personId: PersonID,
        eventId: string,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const [registries, person]: [SchulconnexPushRegistry<true>[], Option<Person<true>>] = await Promise.all([
            this.registryRepo.findAll(),
            this.personRepo.findById(personId),
        ]);

        if (!person) {
            return Err(new SchulconnexPushError(`Person ${personId} not found`));
        }

        const errors: DomainError[] = [];

        for (const registry of registries) {
            const kontexte: KontextWithOrgaAndRolle[] =
                // eslint-disable-next-line no-await-in-loop
                await this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                    personId,
                    registry.serviceProviderId,
                );

            if (kontexte.length > 0) {
                // eslint-disable-next-line no-await-in-loop
                const result: Result<void, DomainError> = await this.adapter.upsertPerson(registry, person);

                keepAlive?.();

                if (!result.ok) {
                    errors.push(result.error);

                    this.logger.logUnknownAsError(
                        `[EventID: ${eventId}] Could not update Person ${personId}`,
                        result.error,
                    );
                }
            }
        }

        if (errors.length > 0) {
            return Err(new SchulconnexPushError(`Could not update Person ${personId}`, errors));
        }

        return Ok();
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

        if (emails.ok) {
            return Ok(emails.value.get(personId));
        }

        if (emailSource.onFailure === 'omit') {
            this.logger.logUnknownAsWarning(
                `Could not resolve email for person ${personId}, pushing without email`,
                emails.error,
            );
            return Ok(undefined);
        }

        return emails;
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
