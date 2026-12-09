import { type EntityManager, RequestContext } from '@mikro-orm/core';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, type Mock, type MockInstance, vi } from 'vitest';

import { createMock, type DeepMocked } from '../../../../../test/utils/createMock.js';
import { DoFactory } from '../../../../../test/utils/do-factory.js';
import { DomainErrorMock } from '../../../../../test/utils/error.mock.js';
import { ConfigTestModule, DatabaseTestModule, LoggingTestModule } from '../../../../../test/utils/index.js';
import { ClassLogger } from '../../../../core/logging/class-logger.js';
import { type ServerConfig } from '../../../../shared/config/index.js';
import { type SchulconnexConfig } from '../../../../shared/config/schulconnex.config.js';
import { type DomainError, SchulconnexPushError } from '../../../../shared/error/index.js';
import { EmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/email-microservice-address-changed.event.js';
import { KafkaRollenerweiterungCreatedEvent } from '../../../../shared/events/kafka-rollenerweiterung-created.event.js';
import { LocksForPersonChangedEvent } from '../../../../shared/events/locks-for-person-changed.event.js';
import { PersonRenamedEvent } from '../../../../shared/events/person-renamed-event.js';
import { type PersonenkontextEventKontextData } from '../../../../shared/events/personenkontext-event.types.js';
import { PersonenkontextUpdatedEvent } from '../../../../shared/events/personenkontext-updated.event.js';
import { RollenerweiterungCreatedEvent } from '../../../../shared/events/rollenerweiterung-created.event.js';
import { RollenerweiterungDeletedEvent } from '../../../../shared/events/rollenerweiterung-deleted.event.js';
import { type PersonenkontextID, type PersonID } from '../../../../shared/types/index.js';
import { Err, Ok } from '../../../../shared/util/result.js';
import { EmailAddressStatus } from '../../../email/domain/email-address.js';
import { EmailResolverService } from '../../../email-resolver/domain/email-resolver.service.js';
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
import { RollenArt } from '../../../rolle/domain/rolle.enums.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { SchulconnexPushHandler } from './schulconnex-push-handler.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';

const personId: PersonID = 'person-1';
const otherPersonId: PersonID = 'person-2';
const organisationId: string = 'schule-1';
const rolleId: string = 'rolle-1';
const serviceProviderId: string = 'service-provider-1';

function createRegistry(
    id: string,
    registryServiceProviderId: string = serviceProviderId,
): SchulconnexPushRegistry<true> {
    return SchulconnexPushRegistry.construct(
        id,
        new Date('2024-01-01T00:00:00.000Z'),
        new Date('2024-01-01T00:00:00.000Z'),
        registryServiceProviderId,
        `https://${id}.example.de`,
        10,
    );
}

function createKontext(id: PersonenkontextID, ofPersonId: PersonID = personId): KontextWithOrgaAndRolle {
    return {
        personenkontext: DoFactory.createPersonenkontext(true, { id, personId: ofPersonId, organisationId, rolleId }),
        organisation: DoFactory.createOrganisation(true, { id: organisationId, typ: OrganisationsTyp.SCHULE }),
        rolle: DoFactory.createRolle(true, { id: rolleId }),
    };
}

function createKontextData(
    id: PersonenkontextID,
    serviceProviderIds: string[] = [serviceProviderId],
): PersonenkontextEventKontextData {
    return {
        id,
        rolleId,
        rolle: RollenArt.LEHR,
        orgaId: organisationId,
        orgaTyp: OrganisationsTyp.SCHULE,
        isItslearningOrga: false,
        serviceProviderExternalSystems: [],
        serviceProviderIds,
    };
}

/** Kontext data of events created before the granted service providers were added */
function createLegacyKontextData(id: PersonenkontextID): PersonenkontextEventKontextData {
    const { serviceProviderIds: _, ...legacy }: PersonenkontextEventKontextData = createKontextData(id);
    return legacy;
}

function createUpdatedEvent(
    newKontexte: PersonenkontextEventKontextData[],
    removedKontexte: PersonenkontextEventKontextData[] = [],
): PersonenkontextUpdatedEvent {
    return new PersonenkontextUpdatedEvent(
        { id: personId, vorname: 'Anna', familienname: 'Test', username: 'anna.test' },
        newKontexte,
        removedKontexte,
        newKontexte,
    );
}

function createPersonRenamedEvent(): PersonRenamedEvent {
    return new PersonRenamedEvent(personId, 'Anna', 'Test', 'anna.test', 'Anna', 'Neu', 'anna.neu');
}

describe('SchulconnexPushHandler', () => {
    let module: TestingModule;
    let sut: SchulconnexPushHandler;
    let registryRepoMock: DeepMocked<SchulconnexPushRegistryRepo>;
    let personRepoMock: DeepMocked<PersonRepository>;
    let personenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;
    let userLockRepoMock: DeepMocked<UserLockRepository>;
    let emailResolverServiceMock: DeepMocked<EmailResolverService>;
    let adapterMock: DeepMocked<SchulconnexPushAdapter>;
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
                { provide: PersonRepository, useValue: createMock(PersonRepository) },
                { provide: DBiamPersonenkontextRepo, useValue: createMock(DBiamPersonenkontextRepo) },
                { provide: UserLockRepository, useValue: createMock(UserLockRepository) },
                { provide: EmailResolverService, useValue: createMock(EmailResolverService) },
                { provide: SchulconnexPushAdapter, useValue: createMock(SchulconnexPushAdapter) },
            ],
        }).compile();

        sut = module.get(SchulconnexPushHandler);
        registryRepoMock = module.get(SchulconnexPushRegistryRepo);
        personRepoMock = module.get(PersonRepository);
        personenkontextRepoMock = module.get(DBiamPersonenkontextRepo);
        userLockRepoMock = module.get(UserLockRepository);
        emailResolverServiceMock = module.get(EmailResolverService);
        adapterMock = module.get(SchulconnexPushAdapter);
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

    function mockCurrent(...current: KontextWithOrgaAndRolle[]): void {
        personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue(current);
    }

    function expectNoPush(): void {
        expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
        expect(adapterMock.deletePerson).not.toHaveBeenCalled();
    }

    describe('handlePersonRenamedEvent', () => {
        it('should log receipt and not push when no registries exist', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent();
            const infoSpy: MockInstance = vi.spyOn(module.get(ClassLogger), 'info');
            registryRepoMock.findAll.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expect(result).toEqual(Ok());
            expect(infoSpy).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${personId}: Received PersonRenamedEvent`,
            );
            expectNoPush();
        });

        it('should return an error when the person is not found', async () => {
            personRepoMock.findById.mockResolvedValueOnce(undefined);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(createPersonRenamedEvent());

            expect(result).toEqual(Err(new SchulconnexPushError(`Person ${personId} not found`)));
            expectNoPush();
        });

        it('should push only the person to registries where it has contexts', async () => {
            mockCurrent(kontext);
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(
                createPersonRenamedEvent(),
                keepAlive,
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, person);
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            expect(keepAlive).toHaveBeenCalled();
        });

        it('should not push the person to registries where it has no contexts', async () => {
            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(createPersonRenamedEvent());

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledWith(
                personId,
                serviceProviderId,
            );
            expectNoPush();
        });

        it('should log and return the errors when the upsert fails', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent();
            const error: DomainError = new DomainErrorMock('person failed');
            const errorSpy: MockInstance = vi.spyOn(module.get(ClassLogger), 'logUnknownAsError');
            mockCurrent(kontext);
            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expect(result).toEqual(Err(new SchulconnexPushError(`Could not update Person ${personId}`, [error])));
            expect(errorSpy).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Could not update Person ${personId}`,
                error,
            );
        });
    });

    describe('handlePersonenkontextUpdatedEvent', () => {
        it('should push the person and then the new context when it grants access', async () => {
            mockCurrent(otherKontext, kontext);

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([createKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledWith(
                personId,
                serviceProviderId,
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, person);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                email,
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledBefore(adapterMock.upsertPersonenkontext);
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
        });

        it('should only push to registries of service providers granted by the new context', async () => {
            const otherRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'other-provider');
            registryRepoMock.findAll.mockResolvedValueOnce([registry, otherRegistry]);
            mockCurrent(kontext);

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([createKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                email,
            );
        });

        it('should decide by the current state for new contexts of events without service providers', async () => {
            mockCurrent(kontext);

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([createLegacyKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
        });

        it('should not push a new context that no longer grants access', async () => {
            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([createKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expect(personRepoMock.findById).not.toHaveBeenCalled();
            expectNoPush();
        });

        it('should delete a removed context but keep the person while another context grants access', async () => {
            mockCurrent(otherKontext);

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([], [createKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                personId,
                kontext.personenkontext.id,
            );
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should delete the removed contexts and then the person when no access is left', async () => {
            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent(
                    [],
                    [createKontextData(kontext.personenkontext.id), createKontextData(otherKontext.personenkontext.id)],
                ),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledTimes(2);
            expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledBefore(adapterMock.deletePerson);
        });

        it('should ignore removed contexts that did not grant the service provider or have no service providers', async () => {
            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent(
                    [],
                    [
                        createKontextData(kontext.personenkontext.id, ['other-provider']),
                        createLegacyKontextData(otherKontext.personenkontext.id),
                    ],
                ),
            );

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            expectNoPush();
        });

        it('should not delete removed Klasse contexts or the person, as Klassen are never pushed', async () => {
            const klasseKontext: PersonenkontextEventKontextData = {
                ...createKontextData('klasse-kontext'),
                orgaTyp: OrganisationsTyp.KLASSE,
            };

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([], [klasseKontext]),
            );

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            expectNoPush();
        });

        it('should only delete the removed non-Klasse contexts', async () => {
            const klasseKontext: PersonenkontextEventKontextData = {
                ...createKontextData('klasse-kontext'),
                orgaTyp: OrganisationsTyp.KLASSE,
            };

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([], [createKontextData(kontext.personenkontext.id), klasseKontext]),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                personId,
                kontext.personenkontext.id,
            );
            expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
        });

        it('should not delete a removed context that grants access again', async () => {
            mockCurrent(kontext);

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([], [createKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expectNoPush();
        });

        it('should do nothing without registries', async () => {
            registryRepoMock.findAll.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([createKontextData(kontext.personenkontext.id)]),
            );

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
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

            it('should not push the contexts when pushing the person fails', async () => {
                const error: DomainError = new DomainErrorMock('person failed');
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));
                mockCurrent(kontext);
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent([
                    createKontextData(kontext.personenkontext.id),
                ]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });

            it('should push the remaining contexts and delete removed ones when pushing a context fails', async () => {
                const error: DomainError = new DomainErrorMock('kontext failed');
                const thirdKontext: KontextWithOrgaAndRolle = createKontext('kontext-3');
                adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Ok()).mockResolvedValueOnce(Err(error));
                mockCurrent(kontext, otherKontext, thirdKontext);
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent(
                    [
                        createKontextData(kontext.personenkontext.id),
                        createKontextData(otherKontext.personenkontext.id),
                        createKontextData(thirdKontext.personenkontext.id),
                    ],
                    [createKontextData('removed-kontext')],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(3);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenLastCalledWith(
                    registry,
                    thirdKontext,
                    userLocks,
                    email,
                );
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    'removed-kontext',
                );
            });

            it('should still delete removed contexts when pushing the person fails', async () => {
                const error: DomainError = new DomainErrorMock('person failed');
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));
                mockCurrent(kontext);
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent(
                    [createKontextData(kontext.personenkontext.id)],
                    [createKontextData('removed-kontext')],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledOnce();
            });

            it('should combine several failures of a registry into one error', async () => {
                const pushError: DomainError = new DomainErrorMock('kontext failed');
                const deleteError: DomainError = new DomainErrorMock('delete failed');
                adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(pushError));
                adapterMock.deletePersonenkontext.mockResolvedValueOnce(Err(deleteError));
                mockCurrent(kontext);
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent(
                    [createKontextData(kontext.personenkontext.id)],
                    [createKontextData('removed-kontext')],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [
                    new SchulconnexPushError(`Push for person ${personId} to registry ${registry.id} failed`, [
                        pushError,
                        deleteError,
                    ]),
                ]);
            });

            it('should delete the other contexts but not the person when deleting a context fails', async () => {
                const error: DomainError = new DomainErrorMock('delete failed');
                adapterMock.deletePersonenkontext.mockResolvedValueOnce(Err(error));
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent(
                    [],
                    [createKontextData(kontext.personenkontext.id), createKontextData(otherKontext.personenkontext.id)],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledTimes(2);
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should return the error when deleting the person fails', async () => {
                const error: DomainError = new DomainErrorMock('delete person failed');
                adapterMock.deletePerson.mockResolvedValueOnce(Err(error));
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent(
                    [],
                    [createKontextData(kontext.personenkontext.id)],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
            });

            it('should not push when the person does not exist', async () => {
                personRepoMock.findById.mockResolvedValueOnce(null);
                mockCurrent(kontext);
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent([
                    createKontextData(kontext.personenkontext.id),
                ]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [new SchulconnexPushError(`Person ${personId} not found`)]);
                expectNoPush();
            });

            it('should not push when the email cannot be resolved', async () => {
                const error: DomainError = new DomainErrorMock('resolver failed');
                emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValueOnce(Err(error));
                mockCurrent(kontext);
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent([
                    createKontextData(kontext.personenkontext.id),
                ]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectFailure(result, event, [error]);
                expectNoPush();
            });

            it('should still push to the other registries when one registry fails or throws', async () => {
                const failingRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2');
                const throwingRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-3');
                const error: DomainError = new DomainErrorMock('push failed');
                const thrown: Error = new Error('boom');
                registryRepoMock.findAll.mockResolvedValueOnce([failingRegistry, throwingRegistry, registry]);
                mockCurrent(kontext);
                adapterMock.upsertPerson.mockImplementation(
                    (target: SchulconnexPushRegistry<true>): Promise<Result<void, DomainError>> => {
                        if (target === throwingRegistry) {
                            return Promise.reject(thrown);
                        }
                        return Promise.resolve(target === failingRegistry ? Err(error) : Ok());
                    },
                );
                const event: PersonenkontextUpdatedEvent = createUpdatedEvent([
                    createKontextData(kontext.personenkontext.id),
                ]);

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

        it('should push all contexts with the new email without pushing the person', async () => {
            mockCurrent(kontext, otherKontext);
            const newEmail: PersonEmailResponse = new PersonEmailResponse(
                EmailAddressStatus.ENABLED,
                'new@example.org',
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(
                createEmailEvent('new@example.org'),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(
                1,
                registry,
                kontext,
                userLocks,
                newEmail,
            );
            expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(
                2,
                registry,
                otherKontext,
                userLocks,
                newEmail,
            );
            expect(emailResolverServiceMock.findEmailsBySpshPersons).not.toHaveBeenCalled();
        });

        it('should push without email when the primary email was removed', async () => {
            mockCurrent(kontext);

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

        it('should do nothing without registries', async () => {
            registryRepoMock.findAll.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(createEmailEvent());

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
        });
    });

    describe('handleLocksForPersonChanged', () => {
        it('should push all contexts with the current locks and the resolved email', async () => {
            mockCurrent(kontext);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(
                new LocksForPersonChangedEvent(personId, [], []),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                email,
            );
        });

        it('should push the lock without email when the email cannot be resolved', async () => {
            const error: DomainError = new DomainErrorMock('resolver failed');
            emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValueOnce(Err(error));
            mockCurrent(kontext);
            const warnSpy: MockInstance = vi.spyOn(module.get(ClassLogger), 'logUnknownAsWarning');

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(
                new LocksForPersonChangedEvent(personId, [], []),
            );

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                kontext,
                userLocks,
                undefined,
            );
            expect(warnSpy).toHaveBeenCalledWith(
                `Could not resolve email for person ${personId}, pushing without email`,
                error,
            );
        });

        it('should push the remaining contexts when one of them fails', async () => {
            const error: DomainError = new DomainErrorMock('kontext failed');
            adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(error));
            mockCurrent(kontext, otherKontext);
            const event: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(personId, [], []);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(event);

            expect(result).toEqual(
                Err(
                    new SchulconnexPushError(
                        `[EventID: ${event.eventID}] Schulconnex push for person ${personId} failed`,
                        [error],
                    ),
                ),
            );
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenLastCalledWith(
                registry,
                otherKontext,
                userLocks,
                email,
            );
        });

        it('should not push anything when the person has no context with access', async () => {
            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(
                new LocksForPersonChangedEvent(personId, [], []),
            );

            expect(result).toEqual(Ok());
            expect(personRepoMock.findById).not.toHaveBeenCalled();
            expectNoPush();
        });
    });

    describe('rollenerweiterung events', () => {
        function affected(id: PersonID, ...personenkontextIds: PersonenkontextID[]): PersonWithPersonenkontextIds {
            return { personId: id, personenkontextIds };
        }

        function createCreatedEvent(): RollenerweiterungCreatedEvent {
            return new RollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId);
        }

        function createDeletedEvent(): RollenerweiterungDeletedEvent {
            return new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId);
        }

        it.each([
            ['created', (): RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent => createCreatedEvent()],
            ['deleted', (): RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent => createDeletedEvent()],
        ])(
            'should not look up persons without a registry for the service provider (%s)',
            async (_: string, createEvent: () => RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent) => {
                registryRepoMock.findAll.mockResolvedValueOnce([createRegistry('registry-2', 'other-provider')]);
                const event: RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent = createEvent();

                const result: Result<void, DomainError> =
                    event instanceof RollenerweiterungCreatedEvent
                        ? await sut.handleRollenerweiterungCreatedEvent(event)
                        : await sut.handleRollenerweiterungDeletedEvent(event);

                expect(result).toEqual(Ok());
                expect(
                    personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                ).not.toHaveBeenCalled();
            },
        );

        it('should page through the affected persons until a batch is not full', async () => {
            const firstBatch: PersonWithPersonenkontextIds[] = Array.from(
                { length: maxBatchSize },
                (_: unknown, i: number) => affected(`person-${i}`, `kontext-${i}`),
            );
            personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree
                .mockResolvedValueOnce(firstBatch)
                .mockResolvedValueOnce([]);

            const result: Result<void, DomainError> =
                await sut.handleRollenerweiterungCreatedEvent(createCreatedEvent());

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree).toHaveBeenNthCalledWith(
                1,
                organisationId,
                rolleId,
                maxBatchSize,
                undefined,
            );
            expect(personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree).toHaveBeenNthCalledWith(
                2,
                organisationId,
                rolleId,
                maxBatchSize,
                firstBatch.at(-1)!.personId,
            );
        });

        it('should handle every person in its own ORM context', async () => {
            const contexts: Map<PersonID, EntityManager | undefined> = new Map();
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockImplementation(
                (id: PersonID): Promise<KontextWithOrgaAndRolle[]> => {
                    contexts.set(id, RequestContext.getEntityManager());
                    return Promise.resolve([]);
                },
            );
            personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                affected(personId, kontext.personenkontext.id),
                affected(otherPersonId, otherKontext.personenkontext.id),
            ]);

            const result: Result<void, DomainError> =
                await sut.handleRollenerweiterungCreatedEvent(createCreatedEvent());

            expect(result).toEqual(Ok());
            expect(contexts.get(personId)).toBeDefined();
            expect(contexts.get(otherPersonId)).toBeDefined();
            expect(contexts.get(personId)).not.toBe(contexts.get(otherPersonId));
        });

        describe('handleRollenerweiterungCreatedEvent', () => {
            it('should push the person and the affected contexts that grant access to the registries of the service provider', async () => {
                const otherRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'other-provider');
                registryRepoMock.findAll.mockResolvedValueOnce([registry, otherRegistry]);
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                    affected(personId, kontext.personenkontext.id),
                ]);
                mockCurrent(otherKontext, kontext);
                const keepAlive: Mock<() => void> = vi.fn();

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungCreatedEvent(
                    new KafkaRollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId),
                    keepAlive,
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
                expect(keepAlive).toHaveBeenCalledTimes(3);
            });

            it('should continue with the remaining persons when a person fails', async () => {
                const error: DomainError = new DomainErrorMock('push failed');
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                    affected(personId, kontext.personenkontext.id),
                    affected(otherPersonId, 'kontext-3'),
                ]);
                personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockImplementation(
                    (id: PersonID): Promise<KontextWithOrgaAndRolle[]> =>
                        Promise.resolve(id === personId ? [kontext] : [createKontext('kontext-3', otherPersonId)]),
                );
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));
                const event: RollenerweiterungCreatedEvent = createCreatedEvent();

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungCreatedEvent(event);

                const logPrefix: string =
                    `[EventID: ${event.eventID}] Schulconnex push for RollenerweiterungCreatedEvent ` +
                    `(orga ${organisationId}, rolle ${rolleId}, sp ${serviceProviderId})`;
                expect(result).toEqual(
                    Err(
                        new SchulconnexPushError(`${logPrefix} failed`, [
                            new SchulconnexPushError(`${logPrefix}: person ${personId} failed`, [error]),
                        ]),
                    ),
                );
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
            });
        });

        describe('handleRollenerweiterungDeletedEvent', () => {
            it('should delete the lost contexts and then the person when no access is left', async () => {
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                    affected(personId, kontext.personenkontext.id),
                ]);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    kontext.personenkontext.id,
                );
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
            });

            it('should only delete the lost contexts while another context grants access', async () => {
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                    affected(personId, kontext.personenkontext.id),
                ]);
                mockCurrent(otherKontext);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledOnce();
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should delete captured contexts that no longer exist, without looking up affected persons', async () => {
                // Rollenerweiterung A deleted first, then Personenkontext X: X is gone, but captured in the event
                const event: RollenerweiterungDeletedEvent = new RollenerweiterungDeletedEvent(
                    organisationId,
                    rolleId,
                    serviceProviderId,
                    [affected(personId, kontext.personenkontext.id)],
                    1,
                    1,
                );

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungDeletedEvent(event);

                expect(result).toEqual(Ok());
                expect(
                    personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree,
                ).not.toHaveBeenCalled();
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    kontext.personenkontext.id,
                );
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, personId);
            });

            it('should only delete captured contexts that lost access and keep the person while access remains', async () => {
                const event: RollenerweiterungDeletedEvent = new RollenerweiterungDeletedEvent(
                    organisationId,
                    rolleId,
                    serviceProviderId,
                    [affected(personId, kontext.personenkontext.id, otherKontext.personenkontext.id)],
                    1,
                    1,
                );
                // otherKontext still grants access, e.g. directly or through another Rollenerweiterung
                mockCurrent(otherKontext);

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungDeletedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    personId,
                    kontext.personenkontext.id,
                );
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should keep contexts that still grant access otherwise', async () => {
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTree.mockResolvedValueOnce([
                    affected(personId, kontext.personenkontext.id),
                ]);
                mockCurrent(kontext);

                const result: Result<void, DomainError> =
                    await sut.handleRollenerweiterungDeletedEvent(createDeletedEvent());

                expect(result).toEqual(Ok());
                expectNoPush();
            });
        });
    });

    describe('concurrency handling', () => {
        it('should push for the same person sequentially', async () => {
            mockCurrent(kontext);
            let resolveFirstPush: ((result: Result<void, DomainError>) => void) | undefined;
            adapterMock.upsertPersonenkontext.mockReturnValueOnce(
                new Promise((resolve: (result: Result<void, DomainError>) => void): void => {
                    resolveFirstPush = resolve;
                }),
            );

            const first: Promise<Result<void, DomainError>> = sut.handlePersonenkontextUpdatedEvent(
                createUpdatedEvent([createKontextData(kontext.personenkontext.id)]),
            );
            await vi.waitFor(() => expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce());
            const second: Promise<Result<void, DomainError>> = sut.handleLocksForPersonChanged(
                new LocksForPersonChangedEvent(personId, [], []),
            );
            await new Promise<void>((resolve: () => void): void => {
                setImmediate(resolve);
            });

            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledOnce();

            resolveFirstPush?.(Ok());

            await expect(Promise.all([first, second])).resolves.toEqual([Ok(), Ok()]);
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledTimes(2);
        });
    });
});
