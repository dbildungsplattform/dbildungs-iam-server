import { Loaded } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import { OrganisationID, PersonenkontextID, PersonID, RolleID } from '../../../shared/types/index.js';
import { OrganisationsTyp } from '../../organisation/domain/organisation.enums.js';
import { RollenArt } from '../../rolle/domain/rolle.enums.js';
import { RolleServiceProviderEntity } from '../../rolle/entity/rolle-service-provider.entity.js';
import { ServiceProvider } from '../../service-provider/domain/service-provider.js';
import { mapEntityToAggregate as mapSPEntityToAggregate } from '../../service-provider/repo/service-provider-entity-mapper.js';
import { ServiceProviderEntity } from '../../service-provider/repo/service-provider.entity.js';
import {
    ERWEITERTE_SERVICE_PROVIDER_BY_PERSON_SQL,
    ErweiterterServiceProviderRow,
} from './erweiterte-service-provider-by-person.sql.js';
import { PersonenkontextEntity } from './personenkontext.entity.js';

export type ExternalPkData = {
    pkId: PersonenkontextID;
    rolleId: RolleID;
    rollenart: RollenArt;
    kennung?: string;
    organisationId?: OrganisationID;
    organisationTyp?: OrganisationsTyp;
    serviceProvider?: ServiceProvider<true>[];
};

export type ErweiterterServiceProviderForPkId = {
    pkId: PersonenkontextID;
    serviceProvider: ServiceProvider<true>;
};

type ExternalPkDataLoaded = Loaded<
    PersonenkontextEntity,
    'organisationId' | 'rolleId.serviceProvider.serviceProvider',
    'organisationId.kennung' | 'organisationId.typ' | 'rolleId.rollenart' | 'rolleId.serviceProvider',
    never
>;

/**
 * Read-only access to the Personenkontext data needed to answer external data requests.
 * Depends only on the EntityManager, so it can be used without the full Personenkontext module.
 */
@Injectable()
export class PersonenkontextExternalReadRepo {
    public constructor(private readonly em: EntityManager) {}

    public async findExternalPkData(personId: PersonID): Promise<ExternalPkData[]> {
        const personenkontextEntities: ExternalPkDataLoaded[] = await this.em.find(
            PersonenkontextEntity,
            { personId },
            {
                populate: [
                    'rolleId.serviceProvider.serviceProvider',
                    'rolleId.serviceProvider.serviceProvider.merkmale',
                    'rolleId.serviceProvider.serviceProvider.rollenartenWhitelist',
                    'organisationId',
                ],
                exclude: [
                    'rolleId.serviceProvider.serviceProvider.logo',
                    'rolleId.serviceProvider.serviceProvider.logoMimeType',
                ],
            },
        );
        return personenkontextEntities.map((pk: ExternalPkDataLoaded) => {
            const serviceProviders: ServiceProviderEntity[] = pk.rolleId
                .unwrap()
                .serviceProvider.getItems()
                .map((rsp: RolleServiceProviderEntity) => rsp.serviceProvider);

            return {
                pkId: pk.id,
                rolleId: pk.rolleId.unwrap().id,
                rollenart: pk.rolleId.unwrap().rollenart,
                kennung: pk.organisationId.unwrap().kennung,
                organisationId: pk.organisationId.unwrap().id,
                organisationTyp: pk.organisationId.unwrap().typ,
                serviceProvider: serviceProviders.map((sp: ServiceProviderEntity) => mapSPEntityToAggregate(sp)),
            };
        });
    }

    public async findErweiterteServiceProviderByPersonId(
        personId: PersonID,
    ): Promise<ErweiterterServiceProviderForPkId[]> {
        const rows: ErweiterterServiceProviderRow[] = await this.em.execute(ERWEITERTE_SERVICE_PROVIDER_BY_PERSON_SQL, [
            personId,
        ]);
        if (rows.length === 0) {
            return [];
        }

        const spIds: string[] = [...new Set(rows.map((r: ErweiterterServiceProviderRow) => r.service_provider_id))];
        const serviceProviders: ServiceProviderEntity[] = await this.em.find(
            ServiceProviderEntity,
            { id: { $in: spIds } },
            {
                populate: ['merkmale', 'rollenartenWhitelist'],
                exclude: ['logo', 'logoMimeType'],
            },
        );
        const spById: Map<string, ServiceProvider<true>> = new Map(
            serviceProviders.map((sp: ServiceProviderEntity) => [sp.id, mapSPEntityToAggregate(sp)]),
        );

        // The query only returns ids of existing service providers, so the lookup always succeeds.
        return rows.map((r: ErweiterterServiceProviderRow) => ({
            pkId: r.personenkontext_id,
            serviceProvider: spById.get(r.service_provider_id)!,
        }));
    }
}
