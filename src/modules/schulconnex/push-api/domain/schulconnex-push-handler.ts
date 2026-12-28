/* eslint-disable no-await-in-loop */
import { EntityManager } from '@mikro-orm/core';
import { EnsureRequestContext } from '@mikro-orm/decorators/legacy';
import { Injectable } from '@nestjs/common';
import { Mutex } from 'async-mutex';

import { EventHandler } from '../../../../core/eventbus/decorators/event-handler.decorator.js';
import { KafkaEventHandler } from '../../../../core/eventbus/decorators/kafka-event-handler.decorator.js';
import { ClassLogger } from '../../../../core/logging/class-logger.js';
import { DomainError } from '../../../../shared/error/domain.error.js';
import { SchulconnexPushError } from '../../../../shared/error/schulconnex-push.error.js';
import { EmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/email-microservice-address-changed.event.js';
import { KafkaEmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/kafka-email-microservice-address-changed.event.js';
import { KafkaLocksForPersonChangedEvent } from '../../../../shared/events/kafka-locks-for-person-changed.event.js';
import { KafkaPersonRenamedEvent } from '../../../../shared/events/kafka-person-renamed-event.js';
import { KafkaPersonenkontextUpdatedEvent } from '../../../../shared/events/kafka-personenkontext-updated.event.js';
import { LocksForPersonChangedEvent } from '../../../../shared/events/locks-for-person-changed.event.js';
import { PersonRenamedEvent } from '../../../../shared/events/person-renamed-event.js';
import { PersonenkontextEventKontextData } from '../../../../shared/events/personenkontext-event.types.js';
import { PersonenkontextUpdatedEvent } from '../../../../shared/events/personenkontext-updated.event.js';
import { OrganisationID, PersonenkontextID, PersonID, RolleID } from '../../../../shared/types/aggregate-ids.types.js';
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
} from '../../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { Rolle } from '../../../rolle/domain/rolle.js';
import { RolleRepo } from '../../../rolle/repo/rolle.repo.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';
import { OrganisationRepository } from '../../../organisation/persistence/organisation.repository.js';
import { SchulconnexPushPersonenkontextDto } from '../adapter/domain/schulconnex-push.dto.js';
import { Organisation } from '../../../organisation/domain/organisation.js';
import { RolleUpdatedEvent } from '../../../../shared/events/rolle-updated.event.js';
import { Personenkontext } from '../../../personenkontext/domain/personenkontext.js';
import { KafkaRolleUpdatedEvent } from '../../../../shared/events/kafka-rolle-updated.event.js';

type EmailSource =
    | {
          type: 'event';
          email: Option<PersonEmailResponse>;
      }
    | {
          type: 'resolver';
      };

export type KeepAliveFn = () => void;

type PushAdditionalData = {
    organisations: Map<OrganisationID, Organisation<true, false>>;
    userLocks: UserLock[];
    email: Option<PersonEmailResponse>;
};

@Injectable()
export class SchulconnexPushHandler {
    private readonly personUpdateMutexes: Map<PersonID, Mutex> = new Map();

    private readonly rolleUpdateBatchSize: number = 100;

    public constructor(
        private readonly logger: ClassLogger,
        private readonly registryRepo: SchulconnexPushRegistryRepo,
        private readonly rolleRepo: RolleRepo,
        private readonly personenkontextRepo: DBiamPersonenkontextRepo,
        private readonly personRepo: PersonRepository,
        private readonly organisationRepo: OrganisationRepository,
        private readonly userLockRepo: UserLockRepository,
        private readonly emailResolverService: EmailResolverService,
        private readonly adapter: SchulconnexPushAdapter,
        private readonly em: EntityManager,
    ) {}

    @EventHandler(RolleUpdatedEvent)
    @KafkaEventHandler(KafkaRolleUpdatedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handleRolleUpdatedEvent(
        event: RolleUpdatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string = `[EventID: ${event.eventID}] ` + `Schulconnex push for rolle ${event.id}`;

        this.logger.info(`${logPrefix}: Received RolleUpdatedEvent`);

        const addedServiceProviderIds: string[] = event.serviceProviderIds.filter(
            (serviceProviderId: string): boolean => !event.oldServiceProviderIds.includes(serviceProviderId),
        );

        const removedServiceProviderIds: string[] = event.oldServiceProviderIds.filter(
            (serviceProviderId: string): boolean => !event.serviceProviderIds.includes(serviceProviderId),
        );

        if (addedServiceProviderIds.length === 0 && removedServiceProviderIds.length === 0) {
            return Ok();
        }

        const registries: SchulconnexPushRegistry<true>[] = await this.registryRepo.findAll();

        const relevantRegistries: SchulconnexPushRegistry<true>[] = registries.filter(
            (registry: SchulconnexPushRegistry<true>): boolean =>
                addedServiceProviderIds.includes(registry.serviceProviderId) ||
                removedServiceProviderIds.includes(registry.serviceProviderId),
        );

        if (relevantRegistries.length === 0) {
            return Ok();
        }

        const errors: unknown[] = [];

        let afterPersonId: PersonID | undefined;

        while (true) {
            const affectedPersonIds: PersonID[] =
                await this.personenkontextRepo.findPersonIdsByRolleWithoutKlassePaginated(
                    event.id,
                    this.rolleUpdateBatchSize,
                    afterPersonId,
                );

            if (affectedPersonIds.length === 0) {
                break;
            }

            const affectedKontexte: Personenkontext<true>[] =
                await this.personenkontextRepo.findByRolleAndPersonIdsWithoutKlasse(event.id, affectedPersonIds);

            for (const personId of affectedPersonIds) {
                try {
                    await this.runExclusiveForPerson(personId, async (): Promise<Result<void, DomainError>> => {
                        for (const registry of relevantRegistries) {
                            try {
                                let registryResult: Result<void, DomainError>;

                                if (addedServiceProviderIds.includes(registry.serviceProviderId)) {
                                    registryResult = await this.handleRolleAddedToRegistry(
                                        event,
                                        personId,
                                        registry,
                                        keepAlive,
                                    );
                                } else {
                                    registryResult = await this.handleRolleRemovedFromRegistry(
                                        personId,
                                        affectedKontexte,
                                        registry,
                                        keepAlive,
                                    );
                                }

                                if (!registryResult.ok) {
                                    errors.push(registryResult.error);

                                    this.logger.logUnknownAsError(
                                        `${logPrefix}: Registry ${registry.id} failed for person ${personId}`,
                                        registryResult.error,
                                    );
                                }
                            } catch (error: unknown) {
                                errors.push(error);

                                this.logger.logUnknownAsError(
                                    `${logPrefix}: Registry ${registry.id} failed for person ${personId}`,
                                    error,
                                );
                            }
                        }

                        return Ok();
                    });
                } catch (error: unknown) {
                    errors.push(error);

                    this.logger.logUnknownAsError(`${logPrefix}: Processing failed for person ${personId}`, error);
                }
            }

            afterPersonId = affectedPersonIds[affectedPersonIds.length - 1];

            keepAlive?.();

            if (affectedPersonIds.length < this.rolleUpdateBatchSize) {
                break;
            }
        }

        if (errors.length > 0) {
            return Err(new SchulconnexPushError(`${logPrefix} failed`, errors));
        }

        return Ok();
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

    @EventHandler(PersonenkontextUpdatedEvent)
    @KafkaEventHandler(KafkaPersonenkontextUpdatedEvent)
    @EnsureRequestContext((handler: SchulconnexPushHandler) => handler.em)
    public async handlePersonenkontextUpdatedEvent(
        event: PersonenkontextUpdatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string = `[EventID: ${event.eventID}] ` + `Schulconnex push for person ${event.person.id}`;

        this.logger.info(`${logPrefix}: Received PersonenkontextUpdatedEvent`);

        return this.runExclusiveForPerson(
            event.person.id,
            (): Promise<Result<void, DomainError>> => this.handlePersonenkontextUpdatedEventExclusive(event, keepAlive),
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
            `[EventID: ${event.eventID}] ` +
                `Received EmailMicroserviceAddressChangedEvent for person ${event.personId}`,
        );

        const email: Option<PersonEmailResponse> = event.newPrimaryAddress
            ? {
                  address: event.newPrimaryAddress,
                  status: EmailAddressStatus.ENABLED,
              }
            : undefined;

        return this.updatePersonenkontexte(
            event.personId,
            event.eventID,
            {
                type: 'event',
                email,
            },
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
            `[EventID: ${event.eventID}] ` + `Received LocksForPersonChangedEvent for person ${event.personId}`,
        );

        return this.updatePersonenkontexte(
            event.personId,
            event.eventID,
            {
                type: 'resolver',
            },
            keepAlive,
        );
    }

    private async handlePersonenkontextUpdatedEventExclusive(
        event: PersonenkontextUpdatedEvent,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string = `[EventID: ${event.eventID}] ` + `Schulconnex push for person ${event.person.id}`;

        const registries: SchulconnexPushRegistry<true>[] = await this.registryRepo.findAll();

        if (registries.length === 0) {
            return Ok();
        }

        const rolleIds: RolleID[] = [
            ...new Set(
                [...event.newKontexte, ...event.removedKontexte, ...event.currentKontexte]
                    .filter((pk: PersonenkontextEventKontextData) => pk.orgaTyp !== OrganisationsTyp.KLASSE)
                    .map((pk: PersonenkontextEventKontextData) => pk.rolleId),
            ),
        ];

        const rollen: Map<RolleID, Rolle<true>> = await this.rolleRepo.findByIds(rolleIds);

        const relevantRegistries: SchulconnexPushRegistry<true>[] = registries.filter(
            (registry: SchulconnexPushRegistry<true>) => this.hasRelevantKontextForRegistry(registry, rollen, event),
        );

        const results: PromiseSettledResult<Result<void, DomainError>>[] = await Promise.allSettled(
            relevantRegistries.map((registry: SchulconnexPushRegistry<true>) =>
                this.pushPersonenkontextUpdatedEventToRegistry(event, registry, rollen, keepAlive),
            ),
        );

        const failures: unknown[] = this.collectAndLogFailures(results, relevantRegistries, logPrefix);

        return failures.length > 0 ? Err(new SchulconnexPushError(`${logPrefix} failed`, failures)) : Ok();
    }

    private hasRelevantKontextForRegistry(
        registry: SchulconnexPushRegistry<true>,
        rollen: Map<RolleID, Rolle<true>>,
        event: PersonenkontextUpdatedEvent,
    ): boolean {
        const filter: (pk: PersonenkontextEventKontextData) => boolean = this.createRegistryKontextFilter(
            registry,
            rollen,
        );

        return [...event.newKontexte, ...event.removedKontexte, ...event.currentKontexte].some(filter);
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

    private async pushPersonenkontextUpdatedEventToRegistry(
        event: PersonenkontextUpdatedEvent,
        registry: SchulconnexPushRegistry<true>,
        rollen: Map<RolleID, Rolle<true>>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const filter: (pk: PersonenkontextEventKontextData) => boolean = this.createRegistryKontextFilter(
            registry,
            rollen,
        );

        const newKontexte: PersonenkontextEventKontextData[] = event.newKontexte.filter(filter);

        const removedKontexte: PersonenkontextEventKontextData[] = event.removedKontexte.filter(filter);

        const currentKontexte: PersonenkontextEventKontextData[] = event.currentKontexte.filter(filter);

        if (newKontexte.length === 0 && removedKontexte.length === 0) {
            return Ok();
        }

        const newIds: Set<PersonenkontextID> = new Set(newKontexte.map((pk: PersonenkontextEventKontextData) => pk.id));

        const hadRelevantKontexte: boolean = this.hadRelevantKontexteBefore(removedKontexte, currentKontexte, newIds);

        const kontexteToUpsert: PersonenkontextEventKontextData[] = hadRelevantKontexte ? newKontexte : currentKontexte;

        const creationResult: Result<void, DomainError> = await this.handleCreation(
            event,
            kontexteToUpsert,
            hadRelevantKontexte,
            registry,
            keepAlive,
        );

        if (!creationResult.ok) {
            return creationResult;
        }

        return this.handleDeletion(event, removedKontexte, currentKontexte, hadRelevantKontexte, registry, keepAlive);
    }

    private async handleDeletion(
        event: PersonenkontextUpdatedEvent,
        removedKontexte: PersonenkontextEventKontextData[],
        currentKontexte: PersonenkontextEventKontextData[],
        hadRelevantKontexte: boolean,
        registry: SchulconnexPushRegistry<true>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        for (const pk of removedKontexte) {
            const result: Result<void, DomainError> = await this.adapter.deletePersonenkontext(
                registry,
                event.person.id,
                pk.id,
            );
            keepAlive?.();
            if (!result.ok) {
                return result;
            }
        }

        if (hadRelevantKontexte && currentKontexte.length === 0) {
            const result: Result<void, DomainError> = await this.adapter.deletePerson(registry, event.person.id);
            keepAlive?.();
            return result;
        }

        return Ok();
    }

    private async handleCreation(
        event: PersonenkontextUpdatedEvent,
        kontexteToUpsert: PersonenkontextEventKontextData[],
        hadRelevantKontexte: boolean,
        registry: SchulconnexPushRegistry<true>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        if (kontexteToUpsert.length === 0) {
            return Ok();
        }

        const data: Result<PushAdditionalData, DomainError> = await this.loadPushAdditionalData(
            event.person.id,
            kontexteToUpsert,
        );

        if (!data.ok) {
            return data;
        }

        const pushKontexte: SchulconnexPushPersonenkontextDto[] = [];

        for (const eventKontext of kontexteToUpsert) {
            const organisation: Organisation<true, false> | undefined = data.value.organisations.get(
                eventKontext.orgaId,
            );

            if (!organisation) {
                return Err(new SchulconnexPushError(`Organisation ${eventKontext.orgaId} not found`));
            }

            pushKontexte.push({
                id: eventKontext.id,
                personId: event.person.id,
                rolleId: eventKontext.rolleId,
                rolle: eventKontext.rolle,
                organisation: {
                    id: eventKontext.orgaId,
                    kennung: eventKontext.orgaKennung,
                    typ: eventKontext.orgaTyp,
                    name: organisation.name,
                },
                userLocks: data.value.userLocks,
                email: data.value.email,
            });
        }

        if (!hadRelevantKontexte) {
            const personResult: Result<void, DomainError> = await this.adapter.upsertPerson(registry, {
                id: event.person.id,
                vorname: event.person.vorname,
                familienname: event.person.familienname,
            });

            keepAlive?.();

            if (!personResult.ok) {
                return personResult;
            }
        }

        for (const pushKontext of pushKontexte) {
            const result: Result<void, DomainError> = await this.adapter.upsertPersonenkontext(registry, pushKontext);

            keepAlive?.();
            if (!result.ok) {
                return result;
            }
        }

        return Ok();
    }

    private hadRelevantKontexteBefore(
        removedKontexte: PersonenkontextEventKontextData[],
        currentKontexte: PersonenkontextEventKontextData[],
        newIds: Set<PersonenkontextID>,
    ): boolean {
        return (
            removedKontexte.length > 0 ||
            currentKontexte.some((pk: PersonenkontextEventKontextData) => !newIds.has(pk.id))
        );
    }

    private createRegistryKontextFilter(
        registry: SchulconnexPushRegistry<true>,
        rollen: Map<RolleID, Rolle<true>>,
    ): (pk: PersonenkontextEventKontextData) => boolean {
        return (pk: PersonenkontextEventKontextData): boolean =>
            pk.orgaTyp !== OrganisationsTyp.KLASSE &&
            rollen.get(pk.rolleId)?.serviceProviderIds.includes(registry.serviceProviderId) === true;
    }

    private async loadPushAdditionalData(
        personId: PersonID,
        kontexte: PersonenkontextEventKontextData[],
    ): Promise<Result<PushAdditionalData, DomainError>> {
        const organisationIds: OrganisationID[] = [
            ...new Set(kontexte.map((kontext: PersonenkontextEventKontextData) => kontext.orgaId)),
        ];

        const [organisations, userLocks, emails]: [
            Map<OrganisationID, Organisation<true, false>>,
            UserLock[],
            Result<Map<PersonID, PersonEmailResponse | undefined>, DomainError>,
        ] = await Promise.all([
            this.organisationRepo.findByIds(organisationIds),
            this.userLockRepo.findByPersonId(personId),
            this.emailResolverService.findEmailsBySpshPersons([personId]),
        ]);

        if (!emails.ok) {
            return emails;
        }

        return Ok({
            organisations,
            userLocks,
            email: emails.value.get(personId),
        });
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
                await this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                    personId,
                    registry.serviceProviderId,
                );

            if (kontexte.length > 0) {
                const result: Result<void, DomainError> = await this.adapter.upsertPerson(registry, {
                    id: person.id,
                    vorname: person.vorname,
                    familienname: person.familienname,
                });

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

    private async updatePersonenkontexte(
        personId: PersonID,
        eventId: string,
        emailSource: EmailSource,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        return this.runExclusiveForPerson(
            personId,
            (): Promise<Result<void, DomainError>> =>
                this.updatePersonenkontexteExclusive(personId, eventId, emailSource, keepAlive),
        );
    }

    private async updatePersonenkontexteExclusive(
        personId: PersonID,
        eventId: string,
        emailSource: EmailSource,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        // Do not fall back to the resolver for email change events: undefined indicates that the primary email was removed and must stay removed.
        const emailPromise: Promise<Option<PersonEmailResponse>> =
            emailSource.type === 'event'
                ? Promise.resolve(emailSource.email)
                : this.emailResolverService.findEmailBySpshPerson(personId);

        const [registries, userLocks, email]: [
            SchulconnexPushRegistry<true>[],
            UserLock[],
            Option<PersonEmailResponse>,
        ] = await Promise.all([this.registryRepo.findAll(), this.userLockRepo.findByPersonId(personId), emailPromise]);

        const errors: DomainError[] = [];

        for (const registry of registries) {
            const kontexte: KontextWithOrgaAndRolle[] =
                await this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                    personId,
                    registry.serviceProviderId,
                );

            for (const kontext of kontexte) {
                const pushKontext: SchulconnexPushPersonenkontextDto = {
                    id: kontext.personenkontext.id,
                    personId: kontext.personenkontext.personId,

                    rolleId: kontext.rolle.id,
                    rolle: kontext.rolle.rollenart,

                    organisation: {
                        id: kontext.organisation.id,
                        kennung: kontext.organisation.kennung,
                        name: kontext.organisation.name,
                        typ: kontext.organisation.typ,
                    },

                    userLocks,
                    email,
                };

                const result: Result<void, DomainError> = await this.adapter.upsertPersonenkontext(
                    registry,
                    pushKontext,
                );
                keepAlive?.();

                if (!result.ok) {
                    errors.push(result.error);

                    this.logger.logUnknownAsError(
                        `[EventID: ${eventId}] ` +
                            `Could not update Personenkontext ` +
                            `${kontext.personenkontext.id} ` +
                            `for person ${personId}`,
                        result.error,
                    );
                }
            }
        }

        if (errors.length > 0) {
            return Err(
                new SchulconnexPushError(`Could not update all Personenkontexte ` + `for person ${personId}`, errors),
            );
        }

        return Ok();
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

    private async handleRolleAddedToRegistry(
        event: RolleUpdatedEvent,
        personId: PersonID,
        registry: SchulconnexPushRegistry<true>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const [currentKontexte, erweiterteKontextIds]: [KontextWithOrgaAndRolle[], Set<PersonenkontextID>] =
            await Promise.all([
                this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                    personId,
                    registry.serviceProviderId,
                ),
                this.personenkontextRepo.findKontextIdsByPersonAndServiceProviderErweiterung(
                    personId,
                    registry.serviceProviderId,
                ),
            ]);

        const previouslyRelevantKontexte: KontextWithOrgaAndRolle[] = this.getPreviouslyRelevantKontexte(
            event,
            registry,
            currentKontexte,
            erweiterteKontextIds,
        );

        const previousIds: Set<PersonenkontextID> = new Set(
            previouslyRelevantKontexte.map(
                (kontext: KontextWithOrgaAndRolle): PersonenkontextID => kontext.personenkontext.id,
            ),
        );

        const newKontexte: KontextWithOrgaAndRolle[] = currentKontexte.filter(
            (kontext: KontextWithOrgaAndRolle): boolean => !previousIds.has(kontext.personenkontext.id),
        );

        if (newKontexte.length === 0) {
            return Ok();
        }

        const [person, userLocks, emails]: [
            Option<Person<true>>,
            UserLock[],
            Result<Map<PersonID, PersonEmailResponse | undefined>, DomainError>,
        ] = await Promise.all([
            this.personRepo.findById(personId),
            this.userLockRepo.findByPersonId(personId),
            this.emailResolverService.findEmailsBySpshPersons([personId]),
        ]);

        if (!person) {
            return Err(new SchulconnexPushError(`Person ${personId} not found`));
        }

        if (!emails.ok) {
            return emails;
        }

        // Fall 1.1: Person hatte vorher keinen relevanten Kontext
        if (previouslyRelevantKontexte.length === 0) {
            const personResult: Result<void, DomainError> = await this.adapter.upsertPerson(registry, {
                id: person.id,
                vorname: person.vorname,
                familienname: person.familienname,
            });

            keepAlive?.();

            if (!personResult.ok) {
                return personResult;
            }
        }

        // Fall 1.1 und 1.3: Nur neu relevante Kontexte pushen.
        for (const kontext of newKontexte) {
            const pushKontext: SchulconnexPushPersonenkontextDto = {
                id: kontext.personenkontext.id,
                personId,
                rolleId: kontext.rolle.id,
                rolle: kontext.rolle.rollenart,
                organisation: {
                    id: kontext.organisation.id,
                    kennung: kontext.organisation.kennung,
                    typ: kontext.organisation.typ,
                    name: kontext.organisation.name,
                },
                userLocks,
                email: emails.value.get(personId),
            };

            const result: Result<void, DomainError> = await this.adapter.upsertPersonenkontext(registry, pushKontext);

            keepAlive?.();

            if (!result.ok) {
                return result;
            }
        }

        return Ok();
    }

    private async handleRolleRemovedFromRegistry(
        personId: PersonID,
        affectedKontexte: Personenkontext<true>[],
        registry: SchulconnexPushRegistry<true>,
        keepAlive?: KeepAliveFn,
    ): Promise<Result<void, DomainError>> {
        const currentKontexte: KontextWithOrgaAndRolle[] =
            await this.personenkontextRepo.findByPersonAndServiceProviderWithOrgaAndRolle(
                personId,
                registry.serviceProviderId,
            );

        const currentKontextIds: Set<PersonenkontextID> = new Set(
            currentKontexte.map((kontext: KontextWithOrgaAndRolle): PersonenkontextID => kontext.personenkontext.id),
        );

        const removedKontexte: Personenkontext<true>[] = affectedKontexte.filter(
            (kontext: Personenkontext<true>): boolean =>
                kontext.personId === personId && !currentKontextIds.has(kontext.id),
        );

        if (removedKontexte.length === 0) {
            return Ok();
        }

        // Fall 1.2 und 1.4: Kontexte zuerst löschen.
        for (const kontext of removedKontexte) {
            const result: Result<void, DomainError> = await this.adapter.deletePersonenkontext(
                registry,
                personId,
                kontext.id,
            );

            keepAlive?.();

            if (!result.ok) {
                return result;
            }
        }

        // Fall 1.2: Person hat keinen relevanten Kontext mehr.
        if (currentKontexte.length === 0) {
            const result: Result<void, DomainError> = await this.adapter.deletePerson(registry, personId);

            keepAlive?.();

            return result;
        }

        // Fall 1.4: Andere relevante Kontexte bleiben bestehen.
        return Ok();
    }

    private getPreviouslyRelevantKontexte(
        event: RolleUpdatedEvent,
        registry: SchulconnexPushRegistry<true>,
        currentKontexte: KontextWithOrgaAndRolle[],
        erweiterteKontextIds: Set<PersonenkontextID>,
    ): KontextWithOrgaAndRolle[] {
        return currentKontexte.filter(
            (kontext: KontextWithOrgaAndRolle) =>
                kontext.rolle.id !== event.id ||
                event.oldServiceProviderIds.includes(registry.serviceProviderId) ||
                erweiterteKontextIds.has(kontext.personenkontext.id),
        );
    }
}
