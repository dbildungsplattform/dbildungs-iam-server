import { createMock, type DeepMocked } from '../../../../test/utils/createMock.js';
import { Test, type TestingModule } from '@nestjs/testing';
import { faker } from '@faker-js/faker';
import { PersonDeleteService } from './person-delete.service.js';
import { DBiamPersonenkontextRepo } from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { PersonRepository } from '../persistence/person.repository.js';
import { ClassLogger } from '../../../core/logging/class-logger.js';
import { type DomainError } from '../../../shared/error/index.js';
import { type Personenkontext } from '../../personenkontext/domain/personenkontext.js';
import { DoFactory } from '../../../../test/utils/do-factory.js';
import { createPersonPermissionsMock } from '../../../../test/utils/index.js';
import { PersonDeleteRolleNotFoundError } from './person-delete-rolle-not-found.error.js';
import { RollenerweiterungRepo } from '../../rolle/repo/rollenerweiterung.repo.js';
import { type Rolle } from '../../rolle/domain/rolle.js';
import { OrganisationsTyp } from '../../organisation/domain/organisation.enums.js';

describe('PersonDeleteService', () => {
    let module: TestingModule;
    let sut: PersonDeleteService;

    let loggerMock: DeepMocked<ClassLogger>;
    let personenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;
    let personRepositoryMock: DeepMocked<PersonRepository>;
    let rollenerweiterungRepoMock: DeepMocked<RollenerweiterungRepo>;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            providers: [
                PersonDeleteService,
                {
                    provide: ClassLogger,
                    useValue: createMock(ClassLogger),
                },
                {
                    provide: PersonRepository,
                    useValue: createMock(PersonRepository),
                },
                {
                    provide: DBiamPersonenkontextRepo,
                    useValue: createMock(DBiamPersonenkontextRepo),
                },
                {
                    provide: RollenerweiterungRepo,
                    useValue: createMock(RollenerweiterungRepo),
                },
            ],
        }).compile();

        sut = module.get(PersonDeleteService);
        loggerMock = module.get(ClassLogger);
        personenkontextRepoMock = module.get(DBiamPersonenkontextRepo);
        personRepositoryMock = module.get(PersonRepository);
        rollenerweiterungRepoMock = module.get(RollenerweiterungRepo);
    });

    afterAll(async () => {
        await module.close();
    });

    beforeEach(() => {
        vi.resetAllMocks();
        rollenerweiterungRepoMock.findApplyingServiceProviderIdsByOrganisationAndRolle.mockResolvedValue([]);
    });

    it('should be defined', () => {
        expect(sut).toBeDefined();
    });

    describe('deletePerson', () => {
        describe('when error during loading of personenkontexte', () => {
            it('should log error', async () => {
                personenkontextRepoMock.findByPerson.mockRejectedValueOnce(new Error('Some error'));

                const res: Result<void, DomainError> = await sut.deletePerson(
                    faker.string.uuid(),
                    createPersonPermissionsMock(),
                );

                expect(res.ok).toBeFalsy();
                expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                    'Error while loading Kontexts of person to delete',
                    expect.any(Error),
                );
            });
        });

        describe('when referenced rolle cannot be loaded for any PK', () => {
            it('should log error', async () => {
                const personenkontextMock: Personenkontext<true> = DoFactory.createPersonenkontext(true, {
                    id: 'dummy-id',
                });
                personenkontextMock.getRolle = vi.fn().mockResolvedValueOnce(undefined);
                personenkontextRepoMock.findByPerson.mockResolvedValueOnce([personenkontextMock]);

                const res: Result<void, DomainError> = await sut.deletePerson(
                    faker.string.uuid(),
                    createPersonPermissionsMock(),
                );

                expect(res.ok).toBeFalsy();
                expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                    'Error while loading Kontexts of person to delete',
                    new PersonDeleteRolleNotFoundError(personenkontextMock),
                );
            });
        });

        describe('when getting referenced rolle for PK is resulting in rejection of promise', () => {
            it('should log error', async () => {
                const personenkontextMock: Personenkontext<true> = DoFactory.createPersonenkontext(true, {
                    id: 'dummy-id',
                });
                personenkontextMock.getRolle = vi.fn().mockRejectedValueOnce(new Error('reason'));
                personenkontextRepoMock.findByPerson.mockResolvedValueOnce([personenkontextMock]);

                const res: Result<void, DomainError> = await sut.deletePerson(
                    faker.string.uuid(),
                    createPersonPermissionsMock(),
                );

                expect(res.ok).toBeFalsy();
                expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                    'Error while loading Kontexts of person to delete',
                    new Error('reason'),
                );
            });
        });

        describe('when a personenkontext belongs to a Klasse', () => {
            it('should pass the organisation type as removed kontext data', async () => {
                const personId: string = faker.string.uuid();
                const personenkontextMock: Personenkontext<true> = DoFactory.createPersonenkontext(true, {
                    id: 'klassen-kontext',
                });
                personenkontextMock.getRolle = vi.fn().mockResolvedValueOnce(DoFactory.createRolle(true));
                personenkontextMock.getOrganisation = vi
                    .fn()
                    .mockResolvedValueOnce(DoFactory.createOrganisation(true, { typ: OrganisationsTyp.KLASSE }));
                personenkontextRepoMock.findByPerson.mockResolvedValueOnce([personenkontextMock]);
                personRepositoryMock.deletePerson.mockResolvedValueOnce({ ok: true, value: undefined });

                await sut.deletePerson(personId, createPersonPermissionsMock());

                expect(personRepositoryMock.deletePerson).toHaveBeenCalledWith(personId, expect.anything(), [
                    expect.objectContaining({ id: 'klassen-kontext', orgaTyp: OrganisationsTyp.KLASSE }),
                ]);
            });
        });

        describe('when a Rollenerweiterung applies to a personenkontext', () => {
            it('should pass the ServiceProviders of the rolle and the Rollenerweiterung as removed kontext data', async () => {
                const personId: string = faker.string.uuid();
                const rolle: Rolle<true> = DoFactory.createRolle(true, { serviceProviderIds: ['direct-sp'] });
                const personenkontextMock: Personenkontext<true> = DoFactory.createPersonenkontext(true, {
                    id: 'dummy-id',
                    rolleId: rolle.id,
                });
                personenkontextMock.getRolle = vi.fn().mockResolvedValueOnce(rolle);
                personenkontextMock.getOrganisation = vi.fn().mockResolvedValueOnce(DoFactory.createOrganisation(true));
                personenkontextRepoMock.findByPerson.mockResolvedValueOnce([personenkontextMock]);
                rollenerweiterungRepoMock.findApplyingServiceProviderIdsByOrganisationAndRolle.mockResolvedValueOnce([
                    {
                        organisationId: personenkontextMock.organisationId,
                        rolleId: rolle.id,
                        serviceProviderId: 'erweitert-sp',
                    },
                ]);
                personRepositoryMock.deletePerson.mockResolvedValueOnce({ ok: true, value: undefined });

                await sut.deletePerson(personId, createPersonPermissionsMock());

                expect(
                    rollenerweiterungRepoMock.findApplyingServiceProviderIdsByOrganisationAndRolle,
                ).toHaveBeenCalledWith([{ organisationId: personenkontextMock.organisationId, rolleId: rolle.id }]);
                expect(personRepositoryMock.deletePerson).toHaveBeenCalledWith(personId, expect.anything(), [
                    expect.objectContaining({ id: 'dummy-id', serviceProviderIds: ['direct-sp', 'erweitert-sp'] }),
                ]);
            });
        });

        describe('when no error during loading of personenkontexte', () => {
            it('should succeed', async () => {
                const personenkontextMock: Personenkontext<true> = DoFactory.createPersonenkontext(true, {
                    id: 'dummy-id',
                });
                personenkontextMock.getRolle = vi.fn().mockResolvedValueOnce(
                    DoFactory.createRolle(true, {
                        serviceProviderData: [DoFactory.createServiceProvider(true)],
                    }),
                );
                personenkontextMock.getOrganisation = vi.fn().mockResolvedValueOnce(DoFactory.createOrganisation(true));
                personenkontextRepoMock.findByPerson.mockResolvedValueOnce([personenkontextMock]);
                personRepositoryMock.deletePerson.mockResolvedValueOnce({ ok: true, value: undefined });

                const res: Result<void, DomainError> = await sut.deletePerson(
                    faker.string.uuid(),
                    createPersonPermissionsMock(),
                );

                expect(res.ok).toBeTruthy();
                expect(loggerMock.error).toHaveBeenCalledTimes(0);
            });
        });
    });

    describe('deletePersonAfterDeadlineExceeded', () => {
        describe('when error during getPersonkontextData', () => {
            it('should log error', async () => {
                personenkontextRepoMock.findByPerson.mockRejectedValueOnce(new Error('Some error'));

                const res: Result<void, DomainError> = await sut.deletePersonAfterDeadlineExceeded(
                    faker.string.uuid(),
                    createPersonPermissionsMock(),
                );

                expect(res.ok).toBeFalsy();
                expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                    'Error while loading Kontexts of person to delete',
                    expect.any(Error),
                );
            });
        });

        describe('when getPersonkontextData succeeds', () => {
            it('should call deletePersonAfterDeadlineExceeded in PersonRepository', async () => {
                const personenkontextMock: Personenkontext<true> = DoFactory.createPersonenkontext(true, {
                    id: 'dummy-id',
                });
                personenkontextMock.getRolle = vi.fn().mockResolvedValueOnce(
                    DoFactory.createRolle(true, {
                        serviceProviderData: [DoFactory.createServiceProvider(true)],
                    }),
                );
                personenkontextMock.getOrganisation = vi.fn().mockResolvedValueOnce(DoFactory.createOrganisation(true));
                personenkontextRepoMock.findByPerson.mockResolvedValueOnce([personenkontextMock]);
                personRepositoryMock.deletePersonAfterDeadlineExceeded.mockResolvedValueOnce({
                    ok: true,
                    value: undefined,
                });

                const res: Result<void, DomainError> = await sut.deletePersonAfterDeadlineExceeded(
                    faker.string.uuid(),
                    createPersonPermissionsMock(),
                );

                expect(res.ok).toBeTruthy();
                expect(loggerMock.error).toHaveBeenCalledTimes(0);
                expect(personRepositoryMock.deletePersonAfterDeadlineExceeded).toHaveBeenCalledTimes(1);
            });
        });
    });
});
