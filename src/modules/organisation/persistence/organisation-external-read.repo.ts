import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';
import { OrganisationID } from '../../../shared/types/index.js';
import { OrganisationsTyp } from '../domain/organisation.enums.js';
import { OrganisationsbeziehungsTyp } from '../domain/organisationsbeziehungs-typ.enum.js';

@Injectable()
export class OrganisationExternalReadRepo {
    public constructor(private readonly em: EntityManager) {}

    public async findSchulKennungenVonBehoerden(behoerdenIds: OrganisationID[]): Promise<string[]> {
        if (behoerdenIds.length === 0) {
            return [];
        }

        const query: string = `
            WITH RECURSIVE hierarchie AS (
                SELECT id FROM public.organisation WHERE id IN (?)
                UNION
                SELECT o.id
                FROM public.organisation o
                INNER JOIN hierarchie h ON o.administriert_von = h.id
            )
            SELECT DISTINCT s.kennung
            FROM public.organisation s
            WHERE s.typ = ?
              AND s.kennung <> ''
              AND s.id IN (
                  SELECT id FROM hierarchie
                  UNION ALL
                  SELECT ob.quell_organisation_id
                  FROM public.organisationsbeziehung ob
                  INNER JOIN hierarchie h ON ob.ziel_organisation_id = h.id
                  WHERE ob.typ = ?
              );
        `;

        const rows: { kennung: string }[] = await this.em.execute(query, [
            behoerdenIds,
            OrganisationsTyp.SCHULE,
            OrganisationsbeziehungsTyp.SCHULAUFSICHT,
        ]);

        return rows.map((row: { kennung: string }) => row.kennung);
    }
}
