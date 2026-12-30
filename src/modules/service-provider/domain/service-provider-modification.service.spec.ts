import { createPersonPermissionsMock } from '../../../../test/utils/auth.mock.js';
import { createMock, type DeepMocked } from '../../../../test/utils/createMock.js';
import { DoFactory } from '../../../../test/utils/do-factory.js';
import { expectErrResult, expectOkResult } from '../../../../test/utils/test-types.js';
import { EventRoutingLegacyKafkaService } from '../../../core/eventbus/services/event-routing-legacy-kafka.service.js';
import { MissingPermissionsError } from '../../../shared/error/missing-permissions.error.js';
import { type DomainError } from '../../../shared/error/domain.error.js';
import { Ok } from '../../../shared/util/result.js';
import { RollenArt } from '../../rolle/domain/rolle.enums.js';
import { type Rollenerweiterung } from '../../rolle/domain/rollenerweiterung.js';
import { RolleRepo } from '../../rolle/repo/rolle.repo.js';
import { RollenerweiterungRepo } from '../../rolle/repo/rollenerweiterung.repo.js';
import { DBiamPersonenkontextRepo } from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { type RollenerweiterungAffectedPerson } from '../../../shared/events/rollenerweiterung-deleted.event.js';
import { ServiceProviderInternalRepo } from '../repo/service-provider.internal.repo.js';
import { ServiceProviderPropertyPermissions, ServiceProviderRepo } from '../repo/service-provider.repo.js';
import { InvalidLogoCombinationError } from './errors/invalid-logo-combination.error.js';
import { ServiceProviderModificationService } from './service-provider-modification.service.js';
import { ServiceProviderMerkmal } from './service-provider.enum.js';
import { type ServiceProvider } from './service-provider.js';

describe('ServiceProviderModificationService', () => {
    let sut: ServiceProviderModificationService;
    let serviceProviderRepoMock: DeepMocked<ServiceProviderRepo>;
    let serviceProviderInternalRepoMock: DeepMocked<ServiceProviderInternalRepo>;
    let rolleRepoMock: DeepMocked<RolleRepo>;
    let rollenerweiterungRepoMock: DeepMocked<RollenerweiterungRepo>;
    let eventServiceMock: DeepMocked<EventRoutingLegacyKafkaService>;
    let personenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;

    beforeEach(() => {
        serviceProviderRepoMock = createMock(ServiceProviderRepo);
        serviceProviderInternalRepoMock = createMock(ServiceProviderInternalRepo);
        rolleRepoMock = createMock(RolleRepo);
        rollenerweiterungRepoMock = createMock(RollenerweiterungRepo);
        eventServiceMock = createMock(EventRoutingLegacyKafkaService);
        personenkontextRepoMock = createMock(DBiamPersonenkontextRepo);
        rollenerweiterungRepoMock.findByServiceProviderIdAndRollenarten.mockResolvedValue([]);
        personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTreeByPerson.mockResolvedValue([]);

        sut = new ServiceProviderModificationService(
            serviceProviderRepoMock,
            serviceProviderInternalRepoMock,
            rolleRepoMock,
            rollenerweiterungRepoMock,
            eventServiceMock,
            personenkontextRepoMock,
        );
    });

    describe('update', () => {
        it('should return InvalidLogoCombinationError when applying frozen properties fails', async () => {
            const permissions: ReturnType<typeof createPersonPermissionsMock> = createPersonPermissionsMock();

            const existingProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                requires2fa: true,
            });

            const serviceProviderToUpdate: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                id: existingProvider.id,
                logo: Buffer.from('invalid-logo-state'),
                logoMimeType: undefined,
            });

            serviceProviderRepoMock.getPermissionsForServiceProvider.mockResolvedValueOnce(
                Ok(ServiceProviderPropertyPermissions.ALL),
            );
            serviceProviderRepoMock.findById.mockResolvedValueOnce(existingProvider);

            const result: Result<ServiceProvider<true>, DomainError> = await sut.update(
                permissions,
                serviceProviderToUpdate,
            );

            expectErrResult(result);
            expect(result.error).toBeInstanceOf(InvalidLogoCombinationError);
            expect(serviceProviderInternalRepoMock.persistAndFlush).not.toHaveBeenCalled();
        });

        it('should return deletion error when removing VERFUEGBAR_FUER_ROLLENERWEITERUNG fails', async () => {
            const permissions: ReturnType<typeof createPersonPermissionsMock> = createPersonPermissionsMock();

            const existingProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                merkmale: [ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG],
            });

            const serviceProviderToUpdate: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                id: existingProvider.id,
                name: existingProvider.name,
                requires2fa: existingProvider.requires2fa,
                merkmale: [],
                rollenartenWhitelist: existingProvider.rollenartenWhitelist,
            });

            const permissionError: MissingPermissionsError = new MissingPermissionsError('Not authorized');

            const deleteResult: Result<null, DomainError | MissingPermissionsError> = {
                ok: false,
                error: permissionError,
            };

            serviceProviderRepoMock.getPermissionsForServiceProvider.mockResolvedValueOnce(
                Ok(ServiceProviderPropertyPermissions.ALL),
            );

            serviceProviderRepoMock.findById.mockResolvedValueOnce(existingProvider);

            rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate.mockResolvedValueOnce(
                deleteResult,
            );

            const result: Result<ServiceProvider<true>, DomainError> = await sut.update(
                permissions,
                serviceProviderToUpdate,
            );

            expect(result.ok).toBe(false);
            if (result.ok) {
                throw new Error('Expected operation to fail');
            }
            expect(result.error).toBe(permissionError);
            expect(rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate).toHaveBeenCalledWith(
                serviceProviderToUpdate.id,
            );
            expect(serviceProviderInternalRepoMock.persistAndFlush).not.toHaveBeenCalled();
        });

        it('should return deletion error when cleanup after changing rollenartenWhitelist fails', async () => {
            const permissions: ReturnType<typeof createPersonPermissionsMock> = createPersonPermissionsMock();

            const existingProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                merkmale: [ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG],
                rollenartenWhitelist: [RollenArt.LEHR],
            });

            const serviceProviderToUpdate: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                id: existingProvider.id,
                name: existingProvider.name,
                requires2fa: existingProvider.requires2fa,
                merkmale: [ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG],
                rollenartenWhitelist: [RollenArt.SYSADMIN],
            });

            const permissionError: MissingPermissionsError = new MissingPermissionsError('Not authorized');

            const deleteResult: Result<null, DomainError | MissingPermissionsError> = {
                ok: false,
                error: permissionError,
            };

            serviceProviderRepoMock.getPermissionsForServiceProvider.mockResolvedValueOnce(
                Ok(ServiceProviderPropertyPermissions.ALL),
            );

            serviceProviderRepoMock.findById.mockResolvedValueOnce(existingProvider);

            rolleRepoMock.existsForServiceProviderId.mockResolvedValueOnce(false);

            rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate.mockResolvedValueOnce(
                deleteResult,
            );

            const result: Result<ServiceProvider<true>, DomainError> = await sut.update(
                permissions,
                serviceProviderToUpdate,
            );

            expect(result.ok).toBe(false);
            if (result.ok) {
                throw new Error('Expected operation to fail');
            }
            expect(result.error).toBe(permissionError);
            expect(rolleRepoMock.existsForServiceProviderId).toHaveBeenCalledWith(
                serviceProviderToUpdate.id,
                expect.arrayContaining([RollenArt.LEHR]),
            );
            expect(rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate).toHaveBeenCalledWith(
                serviceProviderToUpdate.id,
                expect.arrayContaining([RollenArt.LEHR]),
            );
            expect(serviceProviderInternalRepoMock.persistAndFlush).not.toHaveBeenCalled();
        });

        it('should publish RollenerweiterungDeletedEvent per affected tuple after successful deletion', async () => {
            const permissions: ReturnType<typeof createPersonPermissionsMock> = createPersonPermissionsMock();

            const existingProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                merkmale: [ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG],
            });

            const serviceProviderToUpdate: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                id: existingProvider.id,
                name: existingProvider.name,
                requires2fa: existingProvider.requires2fa,
                merkmale: [],
                rollenartenWhitelist: existingProvider.rollenartenWhitelist,
            });

            const affected: Rollenerweiterung<true>[] = [
                DoFactory.createRollenerweiterung<true>(true, { serviceProviderId: existingProvider.id }),
                DoFactory.createRollenerweiterung<true>(true, { serviceProviderId: existingProvider.id }),
            ];

            serviceProviderRepoMock.getPermissionsForServiceProvider.mockResolvedValueOnce(
                Ok(ServiceProviderPropertyPermissions.ALL),
            );
            serviceProviderRepoMock.findById.mockResolvedValueOnce(existingProvider);
            rollenerweiterungRepoMock.findByServiceProviderIdAndRollenarten.mockResolvedValueOnce(affected);
            const affectedPersonen: RollenerweiterungAffectedPerson[][] = [
                [{ personId: 'person-1', kontextIds: ['kontext-1'] }],
                [{ personId: 'person-2', kontextIds: ['kontext-2', 'kontext-3'] }],
            ];
            personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTreeByPerson
                .mockResolvedValueOnce(affectedPersonen[0]!)
                .mockResolvedValueOnce(affectedPersonen[1]!);
            rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate.mockResolvedValueOnce(
                Ok(null),
            );

            const result: Result<ServiceProvider<true>, DomainError> = await sut.update(
                permissions,
                serviceProviderToUpdate,
            );

            expectOkResult(result);
            expect(
                personenkontextRepoMock.findNonKlassenKontexteWithRolleInOrganisationTreeByPerson,
            ).toHaveBeenCalledBefore(rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate);
            expect(eventServiceMock.publishMultiple).toHaveBeenCalledTimes(1);
            const [pairs]: [{ legacyEvent: unknown; kafkaEvent: unknown }[]] = eventServiceMock.publishMultiple.mock
                .calls[0] as [{ legacyEvent: unknown; kafkaEvent: unknown }[]];
            expect(pairs).toHaveLength(2);
            for (const [index, rollenerweiterung] of affected.entries()) {
                expect(pairs[index]?.legacyEvent).toEqual(
                    expect.objectContaining({
                        organisationId: rollenerweiterung.organisationId,
                        rolleId: rollenerweiterung.rolleId,
                        serviceProviderId: rollenerweiterung.serviceProviderId,
                        affectedPersonen: affectedPersonen[index],
                    }),
                );
                expect(pairs[index]?.kafkaEvent).toEqual(
                    expect.objectContaining({
                        organisationId: rollenerweiterung.organisationId,
                        rolleId: rollenerweiterung.rolleId,
                        serviceProviderId: rollenerweiterung.serviceProviderId,
                        affectedPersonen: affectedPersonen[index],
                    }),
                );
            }
        });

        it('should not publish events when deletion fails', async () => {
            const permissions: ReturnType<typeof createPersonPermissionsMock> = createPersonPermissionsMock();

            const existingProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                merkmale: [ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG],
            });

            const serviceProviderToUpdate: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                id: existingProvider.id,
                name: existingProvider.name,
                requires2fa: existingProvider.requires2fa,
                merkmale: [],
                rollenartenWhitelist: existingProvider.rollenartenWhitelist,
            });

            serviceProviderRepoMock.getPermissionsForServiceProvider.mockResolvedValueOnce(
                Ok(ServiceProviderPropertyPermissions.ALL),
            );
            serviceProviderRepoMock.findById.mockResolvedValueOnce(existingProvider);
            rollenerweiterungRepoMock.findByServiceProviderIdAndRollenarten.mockResolvedValueOnce([
                DoFactory.createRollenerweiterung<true>(true, { serviceProviderId: existingProvider.id }),
            ]);
            rollenerweiterungRepoMock.deleteByServiceProviderIdAndRollenartenForSPUpdate.mockResolvedValueOnce({
                ok: false,
                error: new MissingPermissionsError('Not authorized'),
            });

            const result: Result<ServiceProvider<true>, DomainError> = await sut.update(
                permissions,
                serviceProviderToUpdate,
            );

            expectErrResult(result);
            expect(eventServiceMock.publishMultiple).not.toHaveBeenCalled();
        });
    });

    describe('deleteByIdAuthorized', () => {
        it('should succeed if no rollenerweiterungen are found', async () => {
            const permissions: ReturnType<typeof createPersonPermissionsMock> = createPersonPermissionsMock();

            const existingProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true, {
                requires2fa: true,
            });
            serviceProviderRepoMock.findById.mockResolvedValueOnce(existingProvider);
            rolleRepoMock.existsForServiceProviderId.mockResolvedValueOnce(false);
            rollenerweiterungRepoMock.countByServiceProviderIds.mockResolvedValueOnce({});
            serviceProviderRepoMock.deleteByIdAuthorized.mockResolvedValueOnce(Ok());

            const result: Result<void, DomainError> = await sut.deleteByIdAuthorized(permissions, existingProvider.id);

            expectOkResult(result);
        });
    });
});
