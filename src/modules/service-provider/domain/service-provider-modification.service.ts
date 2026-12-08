import { Injectable } from '@nestjs/common';
import { difference, isEqual } from 'lodash-es';

import { EventRoutingLegacyKafkaService } from '../../../core/eventbus/services/event-routing-legacy-kafka.service.js';
import { KafkaRollenerweiterungDeletedEvent } from '../../../shared/events/kafka-rollenerweiterung-deleted.event.js';
import {
    createRollenerweiterungDeletedEventParts,
    RollenerweiterungAffectedPerson,
    RollenerweiterungDeletedEvent,
} from '../../../shared/events/rollenerweiterung-deleted.event.js';
import { DBiamPersonenkontextRepo } from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { DomainError } from '../../../shared/error/domain.error.js';
import { EntityNotFoundError } from '../../../shared/error/entity-not-found.error.js';
import { MissingPermissionsError } from '../../../shared/error/missing-permissions.error.js';
import { IPersonPermissions } from '../../../shared/permissions/person-permissions.interface.js';
import { ServiceProviderID } from '../../../shared/types/aggregate-ids.types.js';
import { Err, Ok } from '../../../shared/util/result.js';
import { RollenArt } from '../../rolle/domain/rolle.enums.js';
import { Rollenerweiterung } from '../../rolle/domain/rollenerweiterung.js';
import { RolleRepo } from '../../rolle/repo/rolle.repo.js';
import { RollenerweiterungRepo } from '../../rolle/repo/rollenerweiterung.repo.js';
import { ServiceProviderInternalRepo } from '../repo/service-provider.internal.repo.js';
import { ServiceProviderPropertyPermissions, ServiceProviderRepo } from '../repo/service-provider.repo.js';
import { DuplicateNameError } from '../specification/error/duplicate-name.error.js';
import { NameUniqueAtOrgaSpecification } from '../specification/name-unique-at-orga.specification.js';
import { AttachedRollenError } from './errors/attached-rollen.error.js';
import { AttachedRollenerweiterungenError } from './errors/attached-rollenerweiterungen.error.js';
import { InvalidLogoCombinationError } from './errors/invalid-logo-combination.error.js';
import { VidisServiceProviderImmutableError } from './errors/vidis-service-provider-immutable.error.js';
import { ServiceProviderKategorie, ServiceProviderMerkmal } from './service-provider.enum.js';
import { ServiceProvider, ServiceProviderUpdateParams } from './service-provider.js';

/**
 * Used when person doesn't have full rights to create/update serviceprovider.
 * - Use these values as default, when creating service providers
 * - Use the keys to copy values of existing service provider, when updating
 */
const SP_EINGESCHRAENKT_DEFAULTS: Pick<
    ServiceProvider<true>,
    'merkmale' | 'rollenartenWhitelist' | 'requires2fa' | 'kategorie'
> = {
    merkmale: [
        ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG,
        ServiceProviderMerkmal.NACHTRAEGLICH_ZUWEISBAR,
        ServiceProviderMerkmal.ANBIETEN_IN_SCHULISCHER_ANGEBOTSVERWALTUNG,
        ServiceProviderMerkmal.ANBIETEN_IN_SCHULISCHER_ROLLENVERWALTUNG,
    ],
    rollenartenWhitelist: [],
    requires2fa: false,
    kategorie: ServiceProviderKategorie.SCHULISCH,
};

@Injectable()
export class ServiceProviderModificationService {
    public constructor(
        private readonly serviceProviderRepo: ServiceProviderRepo,
        private readonly serviceProviderInternalRepo: ServiceProviderInternalRepo,
        private readonly rolleRepo: RolleRepo,
        private readonly rollenerweiterungRepo: RollenerweiterungRepo,
        private readonly eventRouting: EventRoutingLegacyKafkaService,
        private readonly personenkontextRepo: DBiamPersonenkontextRepo,
    ) {}

    public async create(
        permissions: IPersonPermissions,
        serviceProvider: ServiceProvider<false>,
    ): Promise<Result<ServiceProvider<true>, DomainError>> {
        const permissionsResult: Result<ServiceProviderPropertyPermissions, DomainError> =
            await this.serviceProviderRepo.getPermissionsForServiceProvider(permissions, serviceProvider);

        // Not allowed to modify this serviceprovider
        if (!permissionsResult.ok) {
            return permissionsResult;
        }

        const duplicateNameError: Option<DuplicateNameError> = await this.validateUniqueName(serviceProvider);
        if (duplicateNameError) {
            return Err(duplicateNameError);
        }

        // Assign defaults if person only has partial system rights
        if (permissionsResult.value === ServiceProviderPropertyPermissions.EINGESCHRAENKT) {
            // returned error can't happen because SP_EINGESCHRAENKT_DEFAULTS does not include any logo
            serviceProvider.update(SP_EINGESCHRAENKT_DEFAULTS);
        }

        const persistedServiceProvider: ServiceProvider<true> =
            await this.serviceProviderInternalRepo.persistAndFlush(serviceProvider);

        return Ok(persistedServiceProvider);
    }

    public async update(
        permissions: IPersonPermissions,
        serviceProvider: ServiceProvider<true>,
    ): Promise<Result<ServiceProvider<true>, DomainError>> {
        const permissionsResult: Result<ServiceProviderPropertyPermissions, DomainError> =
            await this.serviceProviderRepo.getPermissionsForServiceProvider(permissions, serviceProvider);
        if (!permissionsResult.ok) {
            return permissionsResult;
        }

        const existingProvider: Option<ServiceProvider<true>> = await this.serviceProviderRepo.findById(
            serviceProvider.id,
        );
        if (!existingProvider) {
            return Err(new EntityNotFoundError('ServiceProvider', serviceProvider.id));
        }

        const frozenProperties: ServiceProviderUpdateParams = {
            requires2fa: existingProvider.requires2fa,
        };
        if (permissionsResult.value === ServiceProviderPropertyPermissions.EINGESCHRAENKT) {
            frozenProperties.kategorie = existingProvider.kategorie;
            frozenProperties.merkmale = existingProvider.merkmale;
            frozenProperties.rollenartenWhitelist = existingProvider.rollenartenWhitelist;
        }
        const updateError: Option<InvalidLogoCombinationError> = serviceProvider.update(frozenProperties);
        if (updateError) {
            return Err(updateError);
        }

        const duplicateNameError: Option<DuplicateNameError> = await this.validateUniqueName(serviceProvider);
        if (duplicateNameError) {
            return Err(duplicateNameError);
        }

        const hasRollenartenWhitelistChanged: boolean = !isEqual(
            existingProvider.rollenartenWhitelist,
            serviceProvider.rollenartenWhitelist,
        );
        const forbiddenRollenarten: RollenArt[] =
            serviceProvider.rollenartenWhitelist.length === 0
                ? []
                : difference(Object.values(RollenArt), serviceProvider.rollenartenWhitelist);
        if (hasRollenartenWhitelistChanged && forbiddenRollenarten.length > 0) {
            const attachedRollenError: Option<AttachedRollenError> = await this.getAttachedRollenError(
                serviceProvider.id,
                'Cannot update rollenartenWhitelist with conflicting rollenarten attached to rollen',
                forbiddenRollenarten,
            );
            if (attachedRollenError) {
                return Err(attachedRollenError);
            }
        }

        const hasVerfuegbarFuerRollenerweiterungMerkmalBeenRemoved: boolean =
            !serviceProvider.merkmale.includes(ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG) &&
            existingProvider.merkmale.includes(ServiceProviderMerkmal.VERFUEGBAR_FUER_ROLLENERWEITERUNG);

        if (hasVerfuegbarFuerRollenerweiterungMerkmalBeenRemoved) {
            const deleteResult: Result<null, DomainError> = await this.deleteRollenerweiterungenAndPublish(
                serviceProvider.id,
            );
            if (!deleteResult.ok) {
                return deleteResult;
            }
        } else if (hasRollenartenWhitelistChanged && forbiddenRollenarten.length > 0) {
            const deleteResult: Result<null, DomainError> = await this.deleteRollenerweiterungenAndPublish(
                serviceProvider.id,
                forbiddenRollenarten,
            );
            if (!deleteResult.ok) {
                return deleteResult;
            }
        }

        const persistedServiceProvider: ServiceProvider<true> =
            await this.serviceProviderInternalRepo.persistAndFlush(serviceProvider);

        return Ok(persistedServiceProvider);
    }

    /**
     * Mass deletion bypasses the UnitOfWork and ORM hooks, so the affected tuples are read beforehand.
     * A RollenerweiterungDeletedEvent is published per tuple only after the delete succeeded.
     */
    private async deleteRollenerweiterungenAndPublish(
        serviceProviderId: ServiceProviderID,
        rollenarten?: RollenArt[],
    ): Promise<Result<null, DomainError>> {
        const affected: Rollenerweiterung<true>[] =
            await this.rollenerweiterungRepo.findByServiceProviderIdAndRollenarten(serviceProviderId, rollenarten);
        // Captured before deleting, as the Personenkontexte may be deleted before the events are processed
        const affectedPersons: RollenerweiterungAffectedPerson[][] = [];
        for (const rollenerweiterung of affected) {
            affectedPersons.push(
                // eslint-disable-next-line no-await-in-loop
                await this.personenkontextRepo.findAllNonKlassenKontexteWithRolleInOrganisationTree(
                    rollenerweiterung.organisationId,
                    rollenerweiterung.rolleId,
                ),
            );
        }

        const deleteResult: Result<null, DomainError> =
            rollenarten === undefined
                ? await this.rollenerweiterungRepo.deleteByServiceProviderIdAndRollenartenForSPUpdate(serviceProviderId)
                : await this.rollenerweiterungRepo.deleteByServiceProviderIdAndRollenartenForSPUpdate(
                      serviceProviderId,
                      rollenarten,
                  );

        if (deleteResult.ok) {
            this.eventRouting.publishMultiple(
                affected.flatMap((rollenerweiterung: Rollenerweiterung<true>, index: number) =>
                    createRollenerweiterungDeletedEventParts(
                        affectedPersons[index]!,
                        (chunk: RollenerweiterungAffectedPerson[], part: number, parts: number) =>
                            new RollenerweiterungDeletedEvent(
                                rollenerweiterung.organisationId,
                                rollenerweiterung.rolleId,
                                rollenerweiterung.serviceProviderId,
                                chunk,
                                part,
                                parts,
                            ),
                    ).map((legacyEvent: RollenerweiterungDeletedEvent) => ({
                        legacyEvent,
                        kafkaEvent: new KafkaRollenerweiterungDeletedEvent(
                            legacyEvent.organisationId,
                            legacyEvent.rolleId,
                            legacyEvent.serviceProviderId,
                            legacyEvent.affected,
                            legacyEvent.part,
                            legacyEvent.parts,
                        ),
                    })),
                ),
            );
        }

        return deleteResult;
    }

    public async deleteByIdAuthorized(
        permissions: IPersonPermissions,
        id: ServiceProviderID,
    ): Promise<
        Result<
            void,
            | EntityNotFoundError
            | MissingPermissionsError
            | AttachedRollenError
            | AttachedRollenerweiterungenError
            | VidisServiceProviderImmutableError
        >
    > {
        const serviceProvider: Option<ServiceProvider<true>> = await this.serviceProviderRepo.findById(id);
        if (!serviceProvider) {
            return Err(new EntityNotFoundError('ServiceProvider', id));
        }

        if (serviceProvider.vidisAngebotId) {
            return Err(
                new VidisServiceProviderImmutableError(
                    'ServiceProvider linked to VIDIS cannot be updated or deleted',
                    id,
                ),
            );
        }

        const attachedRollenError: Option<AttachedRollenError> = await this.getAttachedRollenError(
            id,
            'ServiceProvider has attached Rollen and cannot be deleted',
        );
        if (attachedRollenError) {
            return Err(attachedRollenError);
        }

        const rollenerweiterungen: Record<ServiceProviderID, number> =
            await this.rollenerweiterungRepo.countByServiceProviderIds([id]);
        const hasAttachedRollenerweiterungen: boolean = (rollenerweiterungen[id] ?? 0) > 0;
        if (hasAttachedRollenerweiterungen) {
            return Err(
                new AttachedRollenerweiterungenError(
                    'ServiceProvider has attached Rollenerweiterungen and cannot be deleted',
                    id,
                ),
            );
        }

        return this.serviceProviderRepo.deleteByIdAuthorized(permissions, id);
    }

    private async getAttachedRollenError(
        serviceProviderId: ServiceProviderID,
        message: string,
        rollenarten?: RollenArt[],
    ): Promise<Option<AttachedRollenError>> {
        const hasAttachedRollen: boolean = await this.rolleRepo.existsForServiceProviderId(
            serviceProviderId,
            rollenarten,
        );
        if (hasAttachedRollen) {
            return new AttachedRollenError(message, serviceProviderId);
        }

        return;
    }

    private async validateUniqueName(
        serviceProvider: ServiceProvider<true> | ServiceProvider<false>,
    ): Promise<Option<DuplicateNameError>> {
        if (
            !(await new NameUniqueAtOrgaSpecification(this.serviceProviderInternalRepo).isSatisfiedBy(serviceProvider))
        ) {
            return new DuplicateNameError(
                `Duplicate name error: ${serviceProvider.name}`,
                serviceProvider.id ?? undefined,
            );
        }

        return;
    }
}
