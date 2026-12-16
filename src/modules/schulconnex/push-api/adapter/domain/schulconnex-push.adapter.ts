import { Injectable } from '@nestjs/common';

import { DomainError } from '../../../../../shared/error/index.js';
import { PersonID, PersonenkontextID } from '../../../../../shared/types/aggregate-ids.types.js';
import { PersonInfoKontextDtoV2 } from '../../../api/personinfo/v2/person-info-kontext.response.v2.js';
import { PersonInfoPersonDtoV2 } from '../../../api/personinfo/v2/person-info-person.response.v2.js';
import { SchulconnexMapper } from '../../../api/schulconnex-mapper.js';
import { SchulconnexPushRegistry } from '../../domain/schulconnex-push-registry.js';
import { SchulconnexPushApiClient } from '../technical/schulconnex-push-api.client.js';
import { SchulconnexPushPersonDto, SchulconnexPushPersonenkontextDto } from './schulconnex-push.dto.js';

@Injectable()
export class SchulconnexPushAdapter {
    public constructor(private readonly client: SchulconnexPushApiClient) {}

    public async upsertPerson(
        registry: SchulconnexPushRegistry<true>,
        person: SchulconnexPushPersonDto,
    ): Promise<Result<void, DomainError>> {
        const personDto: PersonInfoPersonDtoV2 = SchulconnexMapper.mapPushPerson(person);

        return this.client.upsertPerson(registry, person.id, personDto);
    }

    public async deletePerson(
        registry: SchulconnexPushRegistry<true>,
        personId: PersonID,
    ): Promise<Result<void, DomainError>> {
        return this.client.deletePerson(registry, personId);
    }

    /**
     * Groups (Klassen) are not part of the push API and are therefore not mapped.
     */
    public async upsertPersonenkontext(
        registry: SchulconnexPushRegistry<true>,
        kontext: SchulconnexPushPersonenkontextDto,
    ): Promise<Result<void, DomainError>> {
        const kontextDto: PersonInfoKontextDtoV2 = SchulconnexMapper.mapPushPersonenkontext(kontext);

        return this.client.upsertPersonenkontext(registry, kontext.personId, kontextDto);
    }

    public async deletePersonenkontext(
        registry: SchulconnexPushRegistry<true>,
        personId: PersonID,
        personenkontextId: PersonenkontextID,
    ): Promise<Result<void, DomainError>> {
        return this.client.deletePersonenkontext(registry, personId, personenkontextId);
    }
}
