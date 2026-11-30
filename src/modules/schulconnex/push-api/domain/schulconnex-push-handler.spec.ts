import { EntityManager, RequestContext } from '@mikro-orm/core';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { createMock, type DeepMocked } from '../../../../../test/utils/createMock.js';
import { DoFactory } from '../../../../../test/utils/do-factory.js';
import { DomainErrorMock } from '../../../../../test/utils/error.mock.js';
import { ConfigTestModule, DatabaseTestModule, LoggingTestModule } from '../../../../../test/utils/index.js';
import { KafkaEventService } from '../../../../core/eventbus/services/kafka-event.service.js';
import { KafkaPublishFailedError } from '../../../../core/eventbus/error/publish-failed.error.js';
import { ClassLogger } from '../../../../core/logging/class-logger.js';
import { type ServerConfig } from '../../../../shared/config/index.js';
import { type SchulconnexConfig } from '../../../../shared/config/schulconnex.config.js';
import { type DomainError, SchulconnexPushError } from '../../../../shared/error/index.js';
import { EmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/email-microservice-address-changed.event.js';
import { KafkaRollenerweiterungCreatedEvent } from '../../../../shared/events/kafka-rollenerweiterung-created.event.js';
import { KafkaSchulconnexPushPersonReconciliationRequestedEvent } from '../../../../shared/events/kafka-schulconnex-push-person-reconciliation-requested.event.js';
import { LocksForPersonChangedEvent } from '../../../../shared/events/locks-for-person-changed.event.js';
import { PersonenkontextUpdatedEvent } from '../../../../shared/events/personenkontext-updated.event.js';
import { RollenerweiterungCreatedEvent } from '../../../../shared/events/rollenerweiterung-created.event.js';
import { RollenerweiterungDeletedEvent } from '../../../../shared/events/rollenerweiterung-deleted.event.js';
import { type PersonenkontextID, type PersonID } from '../../../../shared/types/index.js';
import { Err, Ok } from '../../../../shared/util/result.js';
import { EmailResolverService } from '../../../email-microservice/domain/email-resolver.service.js';
import { EmailAddressStatus } from '../../../email/domain/email-address.js';
import { UserLock } from '../../../keycloak-administration/domain/user-lock.js';
import { UserLockRepository } from '../../../keycloak-administration/repository/user-lock.repository.js';
import { OrganisationsTyp } from '../../../organisation/domain/organisation.enums.js';
import { PersonEmailResponse } from '../../../person/api/person-email-response.js';
import { PersonLockOccasion } from '../../../person/domain/person.enums.js';
import { type Person } from '../../../person/domain/person.js';
import { PersonRepository } from '../../../person/persistence/person.repository.js';
import {
    DBiamPersonenkontextRepo,
    type KontextWithOrgaAndRolle,
    type PersonWithPersonenkontextIds,
} from '../../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import { SchulconnexPushDeliveryRepo } from '../persistence/schulconnex-push-delivery.repo.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { type SchulconnexPushDelivery } from './schulconnex-push-delivery.js';
import { SchulconnexPushHandler } from './schulconnex-push-handler.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';

const personId: PersonID = 'person-1';
const organisationId: string = 'schule-1';
const rolleId: string = 'rolle-1';

function createRegistry(id: string, serviceProviderId: string = 'service-provider-1'): SchulconnexPushRegistry<true> {
    return SchulconnexPushRegistry.construct(
        id,
        new Date('2024-01-01T00:00:00.000Z'),
        new Date('2024-01-01T00:00:00.000Z'),
        serviceProviderId,
        `https://${id}.example.de`,
    );
}

function createKontext(id: PersonenkontextID): KontextWithOrgaAndRolle {
    return {
        personenkontext: DoFactory.createPersonenkontext(true, { id, personId, organisationId, rolleId }),
        organisation: DoFactory.createOrganisation(true, { id: organisationId, typ: OrganisationsTyp.SCHULE }),
        rolle: DoFactory.createRolle(true, { id: rolleId }),
    };
}

function createDelivery(
    registry: SchulconnexPushRegistry<true>,
    personenkontextId: PersonenkontextID,
    confirmed: boolean = true,
): SchulconnexPushDelivery {
    return { registryId: registry.id, personId, personenkontextId, organisationId, rolleId, confirmed };
}

function pendingDelivery(
    registry: SchulconnexPushRegistry<true>,
    kontext: KontextWithOrgaAndRolle,
): Omit<SchulconnexPushDelivery, 'confirmed'> {
    return {
        registryId: registry.id,
        personId,
        personenkontextId: kontext.personenkontext.id,
        organisationId,
        rolleId,
    };
}

function createPersonenkontextUpdatedEvent(): PersonenkontextUpdatedEvent {
    return new PersonenkontextUpdatedEvent(
        { id: personId, vorname: 'Anna', familienname: 'Test', username: 'anna.test' },
        [],
        [],
        [],
    );
}

describe('SchulconnexPushHandler', () => {
    let module: TestingModule;
    let sut: SchulconnexPushHandler;
    let registryRepoMock: DeepMocked<SchulconnexPushRegistryRepo>;
    let deliveryRepoMock: DeepMocked<SchulconnexPushDeliveryRepo>;
    let personRepoMock: DeepMocked<PersonRepository>;
    let personenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;
    let userLockRepoMock: DeepMocked<UserLockRepository>;
    let emailResolverServiceMock: DeepMocked<EmailResolverService>;
    let adapterMock: DeepMocked<SchulconnexPushAdapter>;
    let kafkaEventServiceMock: DeepMocked<KafkaEventService>;
    let maxBatchSize: number;

    let registry: SchulconnexPushRegistry<true>;
    let person: Person<true>;
    let userLocks: UserLock[];
    let email: PersonEmailResponse;
    let kontext: KontextWithOrgaAndRolle;
    let otherKontext: KontextWithOrgaAndRolle;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [LoggingTestModule, ConfigTestModule, DatabaseTestModule.forRoot()],
            providers: [
                SchulconnexPushHandler,
                { provide: SchulconnexPushRegistryRepo, useValue: createMock(SchulconnexPushRegistryRepo) },
                { provide: SchulconnexPushDeliveryRepo, useValue: createMock(SchulconnexPushDeliveryRepo) },
                { provide: PersonRepository, useValue: createMock(PersonRepository) },
                { provide: DBiamPersonenkontextRepo, useValue: createMock(DBiamPersonenkontextRepo) },
                { provide: UserLockRepository, useValue: createMock(UserLockRepository) },
                { provide: EmailResolverService, useValue: createMock(EmailResolverService) },
                { provide: SchulconnexPushAdapter, useValue: createMock(SchulconnexPushAdapter) },
                { provide: KafkaEventService, useValue: createMock(KafkaEventService) },
            ],
        }).compile();

        sut = module.get(SchulconnexPushHandler);
        registryRepoMock = module.get(SchulconnexPushRegistryRepo);
        deliveryRepoMock = module.get(SchulconnexPushDeliveryRepo);
        personRepoMock = module.get(PersonRepository);
        personenkontextRepoMock = module.get(DBiamPersonenkontextRepo);
        userLockRepoMock = module.get(UserLockRepository);
        emailResolverServiceMock = module.get(EmailResolverService);
        adapterMock = module.get(SchulconnexPushAdapter);
        kafkaEventServiceMock = module.get(KafkaEventService);
        maxBatchSize = module
            .get<ConfigService<ServerConfig>>(ConfigService)
            .getOrThrow<SchulconnexConfig>('SCHULCONNEX').PUSH_MAX_BATCH_SIZE;
    });

    afterAll(async () => {
        await module.close();
    });

    beforeEach(() => {
        vi.resetAllMocks();
        registry = createRegistry('registry-1');
        person = DoFactory.createPerson(true, { id: personId, vorname: 'Anna', familienname: 'Test' });
        userLocks = [
            UserLock.construct(
                personId,
                'admin',
                undefined,
                PersonLockOccasion.MANUELL_GESPERRT,
                new Date('2024-01-01T00:00:00.000Z'),
            ),
        ];
        email = new PersonEmailResponse(EmailAddressStatus.ENABLED, 'anna@example.org');
        kontext = createKontext('kontext-1');
        otherKontext = createKontext('kontext-2');

        registryRepoMock.findAll.mockResolvedValue([registry]);
        deliveryRepoMock.findByRegistryAndPerson.mockResolvedValue([]);
        deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree.mockResolvedValue([]);
        personRepoMock.findById.mockResolvedValue(person);
        personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([]);
        personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValue([]);
        userLockRepoMock.findByPersonId.mockResolvedValue(userLocks);
        emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValue(Ok(new Map([[personId, email]])));
        adapterMock.upsertPerson.mockResolvedValue(Ok());
        adapterMock.upsertPersonenkontext.mockResolvedValue(Ok());
        adapterMock.deletePersonenkontext.mockResolvedValue(Ok());
        adapterMock.deletePerson.mockResolvedValue(Ok());
    });

    function mockState(desired: KontextWithOrgaAndRolle[], deliveries: SchulconnexPushDelivery[]): void {
        personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue(desired);
        deliveryRepoMock.findByRegistryAndPerson.mockResolvedValue(deliveries);
    }

    function expectNoPush(): void {
        expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
        expect(adapterMock.deletePerson).not.toHaveBeenCalled();
    }

    describe('handlePersonenkontextUpdatedEvent', () => {
        describe('reconciliation', () => {
            it('should record, create and confirm the person and context on first access', async () => {
                mockState([kontext], []);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledWith(
                    personId,
                    registry.serviceProviderId,
                );
                expect(deliveryRepoMock.findByRegistryAndPerson).toHaveBeenCalledWith(registry.id, personId);
                expect(deliveryRepoMock.addPending).toHaveBeenCalledExactlyOnceWith([
                    pendingDelivery(registry, kontext),
                ]);
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, person);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    kontext,
                    userLocks,
                    email,
                );
                expect(deliveryRepoMock.confirm).toHaveBeenCalledExactlyOnceWith(pendingDelivery(registry, kontext));
                expect(deliveryRepoMock.addPending).toHaveBeenCalledBefore(personRepoMock.findById);
                expect(deliveryRepoMock.addPending).toHaveBeenCalledBefore(
                    emailResolverServiceMock.findEmailsBySpshPersons,
                );
                expect(deliveryRepoMock.addPending).toHaveBeenCalledBefore(adapterMock.upsertPerson);
                expect(adapterMock.upsertPerson).toHaveBeenCalledBefore(adapterMock.upsertPersonenkontext);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledBefore(deliveryRepoMock.confirm);
                expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            });

            it('should only push unconfirmed contexts without recreating a person with confirmed contexts', async () => {
                mockState([kontext, otherKontext], [createDelivery(registry, kontext.personenkontext.id)]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(deliveryRepoMock.addPending).toHaveBeenCalledExactlyOnceWith([
                    pendingDelivery(registry, otherKontext),
                ]);
                expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    otherKontext,
                    userLocks,
                    email,
                );
            });

            it('should push pending contexts again including the person', async () => {
                mockState([kontext], [createDelivery(registry, kontext.personenkontext.id, false)]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, person);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
            });

            it('should not push or load push data when all contexts are confirmed', async () => {
                mockState([kontext], [createDelivery(registry, kontext.personenkontext.id)]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(personRepoMock.findById).not.toHaveBeenCalled();
                expectNoPush();
            });

            it('should delete stale contexts and their deliveries while the person keeps other contexts', async () => {
                mockState(
                    [kontext],
                    [
                        createDelivery(registry, kontext.personenkontext.id),
                        createDelivery(registry, otherKontext.personenkontext.id),
                    ],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    otherKontext.personenkontext.id,
                );
                expect(deliveryRepoMock.markPending).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    otherKontext.personenkontext.id,
                ]);
                expect(deliveryRepoMock.markPending).toHaveBeenCalledBefore(adapterMock.deletePersonenkontext);
                expect(deliveryRepoMock.remove).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    otherKontext.personenkontext.id,
                ]);
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledBefore(deliveryRepoMock.remove);
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should not delete anything when marking the deliveries pending fails', async () => {
                const error: Error = new Error('db failed');
                deliveryRepoMock.markPending.mockRejectedValueOnce(error);
                mockState([kontext], [createDelivery(registry, otherKontext.personenkontext.id)]);
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(
                    Err(
                        new SchulconnexPushError(
                            `[EventID: ${event.eventID}] Schulconnex push for person ${personId} failed`,
                            [error],
                        ),
                    ),
                );
                expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
                expect(deliveryRepoMock.remove).not.toHaveBeenCalled();
            });

            it('should delete all contexts and then the person when no context grants access anymore', async () => {
                mockState(
                    [],
                    [
                        createDelivery(registry, kontext.personenkontext.id),
                        createDelivery(registry, otherKontext.personenkontext.id, false),
                    ],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenNthCalledWith(
                    1,
                    registry,
                    personId,
                    kontext.personenkontext.id,
                );
                expect(adapterMock.deletePersonenkontext).toHaveBeenNthCalledWith(
                    2,
                    registry,
                    personId,
                    otherKontext.personenkontext.id,
                );
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
                expect(deliveryRepoMock.remove).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    kontext.personenkontext.id,
                    otherKontext.personenkontext.id,
                ]);
                expect(adapterMock.deletePerson).toHaveBeenCalledBefore(deliveryRepoMock.remove);
                expect(deliveryRepoMock.markPending).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    kontext.personenkontext.id,
                    otherKontext.personenkontext.id,
                ]);
                expect(deliveryRepoMock.markPending).toHaveBeenCalledBefore(adapterMock.deletePersonenkontext);
                expect(personRepoMock.findById).not.toHaveBeenCalled();
            });

            it('should do nothing without contexts and deliveries', async () => {
                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expectNoPush();
                expect(deliveryRepoMock.remove).not.toHaveBeenCalled();
            });

            it('should not look up contexts when no registry exists', async () => {
                registryRepoMock.findAll.mockResolvedValueOnce([]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            });

            it('should reconcile every registry with its own service provider and load the push data once', async () => {
                const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'other-provider');
                registryRepoMock.findAll.mockResolvedValueOnce([registry, secondRegistry]);
                personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockImplementation(
                    (_: PersonID, serviceProviderId: string): Promise<KontextWithOrgaAndRolle[]> =>
                        Promise.resolve(serviceProviderId === registry.serviceProviderId ? [kontext] : [otherKontext]),
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(registry, kontext, userLocks, email);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                    secondRegistry,
                    otherKontext,
                    userLocks,
                    email,
                );
                expect(personRepoMock.findById).toHaveBeenCalledOnce();
                expect(emailResolverServiceMock.findEmailsBySpshPersons).toHaveBeenCalledExactlyOnceWith([personId]);
            });
        });

        describe('failures', () => {
            function expectFailure(
                result: Result<void, DomainError>,
                event: PersonenkontextUpdatedEvent,
                errors: unknown[],
            ): void {
                expect(result).toEqual(
                    Err(
                        new SchulconnexPushError(
                            `[EventID: ${event.eventID}] Schulconnex push for person ${personId} failed`,
                            errors,
                        ),
                    ),
                );
            }

            it('should keep the deliveries pending and skip the contexts when creating the person fails', async () => {
                const error: DomainError = new DomainErrorMock('person failed');
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));
                mockState([kontext], []);
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(deliveryRepoMock.addPending).toHaveBeenCalledOnce();
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
                expect(deliveryRepoMock.confirm).not.toHaveBeenCalled();
            });

            it('should not confirm a context and stop when pushing it fails', async () => {
                const error: DomainError = new DomainErrorMock('kontext failed');
                adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(error));
                mockState([kontext, otherKontext], [createDelivery(registry, 'stale-kontext')]);
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
                expect(deliveryRepoMock.confirm).not.toHaveBeenCalled();
                expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            });

            it('should remove the deliveries of deleted contexts and keep the failed one pending', async () => {
                const error: DomainError = new DomainErrorMock('delete failed');
                adapterMock.deletePersonenkontext.mockResolvedValueOnce(Ok()).mockResolvedValueOnce(Err(error));
                mockState(
                    [kontext],
                    [
                        createDelivery(registry, kontext.personenkontext.id),
                        createDelivery(registry, 'stale-1'),
                        createDelivery(registry, 'stale-2'),
                    ],
                );
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(deliveryRepoMock.markPending).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    'stale-1',
                    'stale-2',
                ]);
                expect(deliveryRepoMock.remove).toHaveBeenCalledExactlyOnceWith(registry.id, ['stale-1']);
            });

            it('should keep the deliveries when deleting the person fails, so the deletion is retried', async () => {
                const error: DomainError = new DomainErrorMock('delete person failed');
                adapterMock.deletePerson.mockResolvedValueOnce(Err(error));
                mockState([], [createDelivery(registry, kontext.personenkontext.id)]);
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledOnce();
                expect(deliveryRepoMock.markPending).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    kontext.personenkontext.id,
                ]);
                expect(deliveryRepoMock.remove).not.toHaveBeenCalled();
            });

            it('should keep all deliveries pending and not delete the person when a context deletion fails', async () => {
                const error: DomainError = new DomainErrorMock('delete failed');
                adapterMock.deletePersonenkontext.mockResolvedValueOnce(Ok()).mockResolvedValueOnce(Err(error));
                mockState(
                    [],
                    [
                        createDelivery(registry, kontext.personenkontext.id),
                        createDelivery(registry, otherKontext.personenkontext.id),
                    ],
                );
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(deliveryRepoMock.markPending).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    kontext.personenkontext.id,
                    otherKontext.personenkontext.id,
                ]);
                expect(deliveryRepoMock.remove).not.toHaveBeenCalled();
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should push the person and context again when access is regained before retrying a failed person deletion', async () => {
                adapterMock.deletePerson.mockResolvedValueOnce(Err(new DomainErrorMock('delete person failed')));
                mockState([], [createDelivery(registry, kontext.personenkontext.id)]);
                await sut.handlePersonenkontextUpdatedEvent(createPersonenkontextUpdatedEvent());
                // The context was deleted from the target and its delivery marked pending; access is granted again
                mockState([kontext], [createDelivery(registry, kontext.personenkontext.id, false)]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, person);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    kontext,
                    userLocks,
                    email,
                );
                expect(adapterMock.upsertPerson).toHaveBeenCalledBefore(adapterMock.upsertPersonenkontext);
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledOnce();
                expect(adapterMock.deletePerson).toHaveBeenCalledOnce();
            });

            it('should delete the contexts again and then the person when retrying a failed person deletion', async () => {
                adapterMock.deletePerson.mockResolvedValueOnce(Err(new DomainErrorMock('delete person failed')));
                mockState([], [createDelivery(registry, kontext.personenkontext.id)]);
                await sut.handlePersonenkontextUpdatedEvent(createPersonenkontextUpdatedEvent());

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledTimes(2);
                expect(adapterMock.deletePerson).toHaveBeenCalledTimes(2);
                expect(deliveryRepoMock.remove).toHaveBeenCalledExactlyOnceWith(registry.id, [
                    kontext.personenkontext.id,
                ]);
                expect(adapterMock.deletePerson.mock.invocationCallOrder[1]).toBeLessThan(
                    deliveryRepoMock.remove.mock.invocationCallOrder[0]!,
                );
            });

            it('should not push when the person does not exist', async () => {
                personRepoMock.findById.mockResolvedValueOnce(null);
                mockState([kontext], []);
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [new SchulconnexPushError(`Person ${personId} not found`)]);
                expect(deliveryRepoMock.addPending).toHaveBeenCalledOnce();
                expect(deliveryRepoMock.confirm).not.toHaveBeenCalled();
                expectNoPush();
            });

            it('should not push when the email cannot be resolved', async () => {
                const error: DomainError = new DomainErrorMock('resolver failed');
                emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValueOnce(Err(error));
                mockState([kontext], []);
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expectNoPush();
            });

            it('should still reconcile the other registries when one registry fails or throws', async () => {
                const failingRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2');
                const throwingRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-3');
                const error: DomainError = new DomainErrorMock('push failed');
                const thrown: Error = new Error('db failed');
                registryRepoMock.findAll.mockResolvedValueOnce([failingRegistry, throwingRegistry, registry]);
                mockState([kontext], []);
                adapterMock.upsertPerson.mockImplementation(
                    (target: SchulconnexPushRegistry<true>): Promise<Result<void, DomainError>> =>
                        Promise.resolve(target === failingRegistry ? Err(error) : Ok()),
                );
                deliveryRepoMock.addPending.mockImplementation(
                    (deliveries: Omit<SchulconnexPushDelivery, 'confirmed'>[]): Promise<void> =>
                        deliveries[0]?.registryId === throwingRegistry.id ? Promise.reject(thrown) : Promise.resolve(),
                );
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdatedEvent();

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error, thrown]);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    kontext,
                    userLocks,
                    email,
                );
            });
        });
    });

    describe('handleEmailAddressChanged', () => {
        function createEmailEvent(newPrimaryAddress?: string): EmailMicroserviceAddressChangedEvent {
            return new EmailMicroserviceAddressChangedEvent(
                personId,
                newPrimaryAddress,
                undefined,
                'old@example.org',
                undefined,
            );
        }

        it('should push all contexts with the new email without recreating the person', async () => {
            mockState([kontext], [createDelivery(registry, kontext.personenkontext.id)]);

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(
                createEmailEvent('new@example.org'),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                new PersonEmailResponse(EmailAddressStatus.ENABLED, 'new@example.org'),
            );
            expect(emailResolverServiceMock.findEmailsBySpshPersons).not.toHaveBeenCalled();
        });

        it('should push without email when the primary email was removed', async () => {
            mockState([kontext], [createDelivery(registry, kontext.personenkontext.id)]);

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(createEmailEvent());

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                undefined,
            );
            expect(emailResolverServiceMock.findEmailsBySpshPersons).not.toHaveBeenCalled();
        });
    });

    describe('handleLocksForPersonChanged', () => {
        it('should push all contexts with the current locks and the resolved email', async () => {
            mockState([kontext], [createDelivery(registry, kontext.personenkontext.id)]);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(
                new LocksForPersonChangedEvent(personId, [], []),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                email,
            );
        });
    });

    describe('rollenerweiterung events', () => {
        const otherPersonId: PersonID = 'person-2';

        function affected(...personIds: PersonID[]): PersonWithPersonenkontextIds[] {
            return personIds.map((id: PersonID) => ({ personId: id, personenkontextIds: [`kontext-of-${id}`] }));
        }

        describe('handleRollenerweiterungCreatedEvent', () => {
            function createCreatedEvent(): RollenerweiterungCreatedEvent {
                return new RollenerweiterungCreatedEvent(organisationId, rolleId, registry.serviceProviderId);
            }

            it('should reconcile the affected persons with the registries of the service provider', async () => {
                const otherRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'other-provider');
                registryRepoMock.findAll.mockResolvedValueOnce([registry, otherRegistry]);
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                    affected(personId),
                );
                mockState([kontext], []);
                const keepAlive: Mock<() => void> = vi.fn();

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungCreatedEvent(
                    createCreatedEvent(),
                    keepAlive,
                );

                expect(result).toEqual(Ok());
                expect(personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree).toHaveBeenCalledWith(
                    organisationId,
                    rolleId,
                    maxBatchSize,
                    undefined,
                );
                expect(deliveryRepoMock.findByRegistryAndPerson).toHaveBeenCalledExactlyOnceWith(registry.id, personId);
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, person);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    kontext,
                    userLocks,
                    email,
                );
                expect(keepAlive).toHaveBeenCalledTimes(3);
            });

            it('should not push contexts that are already confirmed through another grant', async () => {
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                    affected(personId),
                );
                mockState([kontext], [createDelivery(registry, kontext.personenkontext.id)]);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungCreatedEvent(createCreatedEvent());

                expect(result).toEqual(Ok());
                expectNoPush();
            });

            it('should page through the affected persons until a batch is not full', async () => {
                const firstBatch: PersonWithPersonenkontextIds[] = affected(
                    ...Array.from({ length: maxBatchSize }, (_: unknown, i: number) => `person-${i}`),
                );
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree
                    .mockResolvedValueOnce(firstBatch)
                    .mockResolvedValueOnce([]);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungCreatedEvent(createCreatedEvent());

                expect(result).toEqual(Ok());
                expect(
                    personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                ).toHaveBeenNthCalledWith(2, organisationId, rolleId, maxBatchSize, firstBatch.at(-1)!.personId);
            });

            it('should not look up persons when no registry exists for the service provider', async () => {
                registryRepoMock.findAll.mockResolvedValueOnce([createRegistry('registry-2', 'other-provider')]);

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungCreatedEvent(
                    new KafkaRollenerweiterungCreatedEvent(organisationId, rolleId, registry.serviceProviderId),
                );

                expect(result).toEqual(Ok());
                expect(
                    personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                ).not.toHaveBeenCalled();
            });

            it('should reconcile every person in its own ORM context', async () => {
                const contexts: Map<string, EntityManager | undefined> = new Map();
                registryRepoMock.findAll.mockImplementationOnce((): Promise<SchulconnexPushRegistry<true>[]> => {
                    contexts.set('event', RequestContext.getEntityManager());
                    return Promise.resolve([registry]);
                });
                deliveryRepoMock.findByRegistryAndPerson.mockImplementation(
                    (_: string, id: PersonID): Promise<SchulconnexPushDelivery[]> => {
                        contexts.set(id, RequestContext.getEntityManager());
                        return Promise.resolve([]);
                    },
                );
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                    affected(personId, otherPersonId),
                );

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungCreatedEvent(createCreatedEvent());

                expect(result).toEqual(Ok());
                const eventContext: EntityManager | undefined = contexts.get('event');
                const personContext: EntityManager | undefined = contexts.get(personId);
                const otherPersonContext: EntityManager | undefined = contexts.get(otherPersonId);
                expect(eventContext).toBeDefined();
                expect(personContext).toBeDefined();
                expect(otherPersonContext).toBeDefined();
                expect(new Set([eventContext, personContext, otherPersonContext]).size).toBe(3);
            });

            it('should continue with the remaining persons when a person fails', async () => {
                const error: DomainError = new DomainErrorMock('push failed');
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                    affected(personId, otherPersonId),
                );
                mockState([kontext], []);
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));
                const event: RollenerweiterungCreatedEvent = createCreatedEvent();

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungCreatedEvent(event);

                const logPrefix: string =
                    `[EventID: ${event.eventID}] Schulconnex push for RollenerweiterungCreatedEvent ` +
                    `(orga ${organisationId}, rolle ${rolleId}, sp ${registry.serviceProviderId})`;
                expect(result).toEqual(
                    Err(
                        new SchulconnexPushError(`${logPrefix} failed`, [
                            new SchulconnexPushError(`${logPrefix}: person ${personId} failed`, [error]),
                        ]),
                    ),
                );
                expect(deliveryRepoMock.findByRegistryAndPerson).toHaveBeenCalledWith(registry.id, otherPersonId);
            });
        });

        describe('handleRollenerweiterungDeletedEvent', () => {
            function createDeletedEvent(): RollenerweiterungDeletedEvent {
                return new RollenerweiterungDeletedEvent(organisationId, rolleId, registry.serviceProviderId);
            }

            /** Behaves like a keyset-paginated query over the given IDs */
            function keysetPage(ids: PersonID[]): (count: number, afterPersonId?: PersonID) => PersonID[] {
                const sorted: PersonID[] = [...ids].sort();

                return (count: number, afterPersonId?: PersonID): PersonID[] =>
                    sorted.filter((id: PersonID) => afterPersonId === undefined || id > afterPersonId).slice(0, count);
            }

            function sortableIds(prefix: string, count: number): PersonID[] {
                return Array.from(
                    { length: count },
                    (_: unknown, i: number) => `${prefix}-${String(i).padStart(4, '0')}`,
                );
            }

            it('should delete deliveries of persons whose context and rollenerweiterung are both gone', async () => {
                deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree.mockResolvedValueOnce([personId]);
                mockState([], [createDelivery(registry, kontext.personenkontext.id)]);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                expect(result).toEqual(Ok());
                expect(
                    personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                ).toHaveBeenCalledExactlyOnceWith(organisationId, rolleId, maxBatchSize, undefined);
                expect(deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree).toHaveBeenCalledExactlyOnceWith(
                    [registry.id],
                    organisationId,
                    rolleId,
                    maxBatchSize,
                    undefined,
                );
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    kontext.personenkontext.id,
                );
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
            });

            it('should keep contexts that still grant access otherwise', async () => {
                deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree.mockResolvedValueOnce([personId]);
                mockState([kontext], [createDelivery(registry, kontext.personenkontext.id)]);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                expect(result).toEqual(Ok());
                expectNoPush();
            });

            it('should reconcile persons holding the rolle and persons with deliveries once each', async () => {
                const thirdPersonId: PersonID = 'person-3';
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                    affected(personId, thirdPersonId),
                );
                deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree.mockResolvedValueOnce([
                    otherPersonId,
                    thirdPersonId,
                ]);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                expect(result).toEqual(Ok());
                expect(
                    deliveryRepoMock.findByRegistryAndPerson.mock.calls.map(([, id]: [string, PersonID]) => id),
                ).toEqual([personId, otherPersonId, thirdPersonId]);
            });

            it('should page through both sources without skipping or repeating persons', async () => {
                // Both sources start with a full page; the first merged page ends within the delivery page
                const holders: PersonID[] = sortableIds('a', maxBatchSize);
                const delivered: PersonID[] = [holders[0]!, ...sortableIds('0', maxBatchSize - 1)];
                const nextHolders: (count: number, afterPersonId?: PersonID) => PersonID[] = keysetPage(holders);
                const nextDelivered: (count: number, afterPersonId?: PersonID) => PersonID[] = keysetPage(delivered);
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockImplementation(
                    (_: string, __: string, count: number, afterPersonId?: PersonID) =>
                        Promise.resolve(
                            nextHolders(count, afterPersonId).map((id: PersonID) => ({
                                personId: id,
                                personenkontextIds: [`kontext-of-${id}`],
                            })),
                        ),
                );
                deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree.mockImplementation(
                    (_: string[], __: string, ___: string, count: number, afterPersonId?: PersonID) =>
                        Promise.resolve(nextDelivered(count, afterPersonId)),
                );

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                const reconciled: PersonID[] = deliveryRepoMock.findByRegistryAndPerson.mock.calls.map(
                    ([, id]: [string, PersonID]) => id,
                );
                expect(result).toEqual(Ok());
                expect(reconciled).toEqual([...new Set([...holders, ...delivered])].sort());
                expect(reconciled).toHaveLength(2 * maxBatchSize - 1);
                expect(personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree).toHaveBeenCalledTimes(
                    2,
                );
                expect(
                    personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                ).toHaveBeenNthCalledWith(2, organisationId, rolleId, maxBatchSize, holders[0]);
                expect(deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree).toHaveBeenNthCalledWith(
                    2,
                    [registry.id],
                    organisationId,
                    rolleId,
                    maxBatchSize,
                    holders[0],
                );
            });

            it('should delete a context pushed by a reconciliation that was running when the rollenerweiterung was deleted', async () => {
                // First reconciliation: context granted, no deliveries yet. Second one: context revoked, delivery recorded.
                personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle
                    .mockResolvedValueOnce([kontext])
                    .mockResolvedValueOnce([]);
                deliveryRepoMock.findByRegistryAndPerson
                    .mockResolvedValueOnce([])
                    .mockResolvedValueOnce([createDelivery(registry, kontext.personenkontext.id)]);
                let resolveEmail: (() => void) | undefined;
                emailResolverServiceMock.findEmailsBySpshPersons.mockReturnValueOnce(
                    new Promise((resolve: (value: Result<Map<PersonID, PersonEmailResponse>, DomainError>) => void) => {
                        resolveEmail = (): void => resolve(Ok(new Map([[personId, email]])));
                    }),
                );
                // The delivery lookup misses the person, only the current Personenkontext finds it
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                    affected(personId),
                );

                const running: Promise<Result<void, DomainError>> = sut.handlePersonenkontextUpdatedEvent(
                    createPersonenkontextUpdatedEvent(),
                );
                await vi.waitFor(() => expect(emailResolverServiceMock.findEmailsBySpshPersons).toHaveBeenCalledOnce());
                const deletion: Promise<Result<void, DomainError>> =
                    sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());
                await vi.waitFor(() =>
                    expect(
                        personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                    ).toHaveBeenCalled(),
                );
                resolveEmail?.();

                await expect(Promise.all([running, deletion])).resolves.toEqual([Ok(), Ok()]);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    kontext.personenkontext.id,
                );
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledBefore(adapterMock.deletePersonenkontext);
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
            });
        });
    });

    describe('with Kafka enabled', () => {
        let kafkaSut: SchulconnexPushHandler;

        beforeEach(() => {
            const config: ConfigService<ServerConfig> = module.get(ConfigService);
            kafkaSut = new SchulconnexPushHandler(
                module.get(ClassLogger),
                registryRepoMock,
                deliveryRepoMock,
                personRepoMock,
                personenkontextRepoMock,
                userLockRepoMock,
                emailResolverServiceMock,
                adapterMock,
                kafkaEventServiceMock,
                module.get(EntityManager),
                {
                    getOrThrow: (key: string): unknown =>
                        key === 'KAFKA' ? { ENABLED: true } : config.getOrThrow(key as keyof ServerConfig),
                } as unknown as ConfigService<ServerConfig>,
            );
            kafkaEventServiceMock.publishMultiple.mockResolvedValue(Ok());
        });

        function reconciliationRequest(id: PersonID): KafkaSchulconnexPushPersonReconciliationRequestedEvent {
            return new KafkaSchulconnexPushPersonReconciliationRequestedEvent(id, registry.serviceProviderId);
        }

        function publishedRequests(): { personId: PersonID; serviceProviderId: string; kafkaKey: string }[][] {
            return kafkaEventServiceMock.publishMultiple.mock.calls.map(([events]: [unknown[]]) =>
                (events as KafkaSchulconnexPushPersonReconciliationRequestedEvent[]).map(
                    (request: KafkaSchulconnexPushPersonReconciliationRequestedEvent) => {
                        expect(request).toBeInstanceOf(KafkaSchulconnexPushPersonReconciliationRequestedEvent);
                        return {
                            personId: request.personId,
                            serviceProviderId: request.serviceProviderId,
                            kafkaKey: request.kafkaKey,
                        };
                    },
                ),
            );
        }

        it('should request a reconciliation per affected person instead of reconciling directly', async () => {
            personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce(
                [personId, 'person-2'].map((id: PersonID) => ({ personId: id, personenkontextIds: [] })),
            );
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await kafkaSut.handleRollenerweiterungCreatedEvent(
                new RollenerweiterungCreatedEvent(organisationId, rolleId, registry.serviceProviderId),
                keepAlive,
            );

            expect(result).toEqual(Ok());
            expect(publishedRequests()).toEqual([
                [
                    { personId, serviceProviderId: registry.serviceProviderId, kafkaKey: personId },
                    { personId: 'person-2', serviceProviderId: registry.serviceProviderId, kafkaKey: 'person-2' },
                ],
            ]);
            expect(keepAlive).toHaveBeenCalledOnce();
            expect(deliveryRepoMock.findByRegistryAndPerson).not.toHaveBeenCalled();
            expectNoPush();
        });

        it('should publish once per page and nothing for an empty page', async () => {
            const firstPage: PersonID[] = Array.from({ length: maxBatchSize }, (_: unknown, i: number) => `p-${i}`);
            deliveryRepoMock.findPersonIdsWithRolleInOrganisationTree
                .mockResolvedValueOnce(firstPage)
                .mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await kafkaSut.handleRollenerweiterungDeletedEvent(
                new RollenerweiterungDeletedEvent(organisationId, rolleId, registry.serviceProviderId),
            );

            expect(result).toEqual(Ok());
            expect(kafkaEventServiceMock.publishMultiple).toHaveBeenCalledOnce();
            expect(publishedRequests()[0]).toHaveLength(maxBatchSize);
        });

        it('should fail the event when publishing fails, so it is retried', async () => {
            const error: KafkaPublishFailedError = new KafkaPublishFailedError('broker down');
            kafkaEventServiceMock.publishMultiple.mockResolvedValueOnce(Err(error));
            personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                { personId, personenkontextIds: [] },
            ]);
            const event: RollenerweiterungCreatedEvent = new RollenerweiterungCreatedEvent(
                organisationId,
                rolleId,
                registry.serviceProviderId,
            );

            const result: Result<void, DomainError> = await kafkaSut.handleRollenerweiterungCreatedEvent(event);

            expect(result).toEqual(
                Err(
                    new SchulconnexPushError(
                        `[EventID: ${event.eventID}] Schulconnex push for RollenerweiterungCreatedEvent ` +
                            `(orga ${organisationId}, rolle ${rolleId}, sp ${registry.serviceProviderId}) failed`,
                        [error],
                    ),
                ),
            );
        });

        describe('handlePersonReconciliationRequested', () => {
            it('should reconcile the person with the registries of the service provider only', async () => {
                registryRepoMock.findAll.mockResolvedValueOnce([registry, createRegistry('registry-2', 'other')]);
                mockState([kontext], []);

                const result: Result<void, DomainError> = await kafkaSut.handlePersonReconciliationRequested(
                    reconciliationRequest(personId),
                );

                expect(result).toEqual(Ok());
                expect(deliveryRepoMock.findByRegistryAndPerson).toHaveBeenCalledExactlyOnceWith(registry.id, personId);
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, person);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    kontext,
                    userLocks,
                    email,
                );
            });

            it('should return the failure, so the request is retried', async () => {
                const error: DomainError = new DomainErrorMock('push failed');
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));
                mockState([kontext], []);
                const event: KafkaSchulconnexPushPersonReconciliationRequestedEvent = reconciliationRequest(personId);

                const result: Result<void, DomainError> = await kafkaSut.handlePersonReconciliationRequested(event);

                expect(result).toEqual(
                    Err(
                        new SchulconnexPushError(
                            `[EventID: ${event.eventID}] Schulconnex push for person ${personId} ` +
                                `(sp ${registry.serviceProviderId}) failed`,
                            [error],
                        ),
                    ),
                );
            });

            it('should do nothing without a registry for the service provider', async () => {
                registryRepoMock.findAll.mockResolvedValueOnce([createRegistry('registry-2', 'other')]);

                const result: Result<void, DomainError> = await kafkaSut.handlePersonReconciliationRequested(
                    reconciliationRequest(personId),
                );

                expect(result).toEqual(Ok());
                expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            });
        });
    });

    describe('keepAlive', () => {
        it('should keep the handler alive after every adapter operation', async () => {
            mockState(
                [kontext, otherKontext],
                [createDelivery(registry, 'stale-1', false), createDelivery(registry, 'stale-2', false)],
            );
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createPersonenkontextUpdatedEvent(),
                keepAlive,
            );

            expect(result).toEqual(Ok());
            // person, two contexts, two stale contexts
            expect(keepAlive).toHaveBeenCalledTimes(5);
        });

        it('should keep the handler alive after deleting the person', async () => {
            mockState([], [createDelivery(registry, kontext.personenkontext.id)]);
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createPersonenkontextUpdatedEvent(),
                keepAlive,
            );

            expect(result).toEqual(Ok());
            expect(keepAlive).toHaveBeenCalledTimes(2);
            expect(keepAlive.mock.invocationCallOrder[1]).toBeGreaterThan(
                adapterMock.deletePerson.mock.invocationCallOrder[0]!,
            );
        });
    });

    describe('concurrency handling', () => {
        it('should reconcile the same person sequentially', async () => {
            mockState([kontext], []);
            let resolveFirstPush: ((result: Result<void, DomainError>) => void) | undefined;
            adapterMock.upsertPersonenkontext.mockReturnValueOnce(
                new Promise((resolve: (result: Result<void, DomainError>) => void): void => {
                    resolveFirstPush = resolve;
                }),
            );

            const first: Promise<Result<void, DomainError>> = sut.handlePersonenkontextUpdatedEvent(
                createPersonenkontextUpdatedEvent(),
            );
            await vi.waitFor(() => expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce());
            const second: Promise<Result<void, DomainError>> = sut.handleLocksForPersonChanged(
                new LocksForPersonChangedEvent(personId, [], []),
            );
            await new Promise<void>((resolve: () => void): void => {
                setImmediate(resolve);
            });

            expect(deliveryRepoMock.findByRegistryAndPerson).toHaveBeenCalledOnce();

            resolveFirstPush?.(Ok());

            await expect(Promise.all([first, second])).resolves.toEqual([Ok(), Ok()]);
            expect(deliveryRepoMock.findByRegistryAndPerson).toHaveBeenCalledTimes(2);
        });
    });
});
