/**
 * Pairs of personenkontext_id and service_provider_id granted via Rollenerweiterung for a person (bound via `?`).
 * A Rollenerweiterung at an organisation also applies to all organisations below it (administriert_von).
 */
export const ERWEITERTE_SERVICE_PROVIDER_BY_PERSON_SQL: string = `
    WITH RECURSIVE
    expanded_rollenerweiterung AS (
        SELECT
            re.rolle_id,
            re.organisation_id,
            re.service_provider_id
        FROM
            public.rollenerweiterung re
        UNION ALL
        SELECT
            exp.rolle_id,
            o.id,
            exp.service_provider_id
        FROM
            expanded_rollenerweiterung exp
            INNER JOIN public.organisation o ON o.administriert_von = exp.organisation_id
    )
    SELECT
        pk.id as personenkontext_id,
        ere.service_provider_id as service_provider_id
    FROM
        public.personenkontext pk
    INNER JOIN
        expanded_rollenerweiterung ere ON (pk.organisation_id = ere.organisation_id AND pk.rolle_id = ere.rolle_id)
    WHERE pk.person_id = ?
`;

export type ErweiterterServiceProviderRow = {
    personenkontext_id: string;
    service_provider_id: string;
};
