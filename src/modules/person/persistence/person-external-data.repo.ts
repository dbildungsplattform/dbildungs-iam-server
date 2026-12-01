import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';

import { Person } from '../domain/person.js';
import { PersonEntity } from './person.entity.js';
import { mapEntityToAggregate } from './person.repository.js';

/**
 * Read-only access to the Person data needed to answer external data requests.
 * Depends only on the EntityManager, so it can be used without the full Person module.
 */
@Injectable()
export class PersonExternalDataRepo {
    public constructor(private readonly em: EntityManager) {}

    public async findByKeycloakUserId(keycloakUserId: string): Promise<Option<Person<true>>> {
        const person: Option<PersonEntity> = await this.em.findOne(PersonEntity, { keycloakUserId });

        if (person) {
            return mapEntityToAggregate(person);
        }

        return null;
    }
}
