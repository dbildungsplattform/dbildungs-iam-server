import { Injectable } from '@nestjs/common';
import { ClassLogger } from '../../../core/logging/class-logger.js';
import {
    DomainError,
    EntityCouldNotBeCreated,
    EntityCouldNotBeUpdated,
    EntityNotFoundError,
    MissingPermissionsError,
} from '../../../shared/error/index.js';
import { Paged } from '../../../shared/paging/paged.js';
import { IPersonPermissions } from '../../../shared/permissions/person-permissions.interface.js';
import { ScopeOperator } from '../../../shared/persistence/index.js';
import { OrganisationID } from '../../../shared/types/aggregate-ids.types.js';
import { NameValidator } from '../../../shared/validation/name-validator.js';
import { RollenSystemRecht } from '../../rolle/domain/systemrecht.js';
import {
    OrganisationRepository,
    type OrganisationSearchOptions,
    type OrganisationsbeziehungSearchOptions,
} from '../persistence/organisation.repository.js';
import { OrganisationScope } from '../persistence/organisation.scope.js';
import { BehoerdeAdministriertVon } from '../specification/behoerde-administriert-von.js';
import { BehoerdeNameUnique } from '../specification/behoerde-name-eindeutig.js';
import { EmailAdressOnOrganisationTyp } from '../specification/email-on-organisation-type.js';
import { BehoerdeAdministriertVonError } from '../specification/error/behoerde-administriert-von.error.js';
import { BehoerdeNameEindeutigError } from '../specification/error/behoerde-name-eindeutig.error.js';
import { EmailAdressOnOrganisationTypError } from '../specification/error/email-adress-on-organisation-typ-error.js';
import { KennungOnlyForSchuleError } from '../specification/error/kennung-only-for-schule.error.js';
import { KennungRequiredForSchuleError } from '../specification/error/kennung-required-for-schule.error.js';
import { KennungForOrganisationWithTrailingSpaceError } from '../specification/error/kennung-with-trailing-space.error.js';
import { KlasseNurVonSchuleAdministriertError } from '../specification/error/klasse-nur-von-schule-administriert.error.js';
import { KlasseWithoutNumberOrLetterError } from '../specification/error/klasse-without-number-or-letter.error.js';
import { KlassenNameAnSchuleEindeutigError } from '../specification/error/klassen-name-an-schule-eindeutig.error.js';
import { NameRequiredForSchuleError } from '../specification/error/name-required-for-schule.error.js';
import { NameForOrganisationWithTrailingSpaceError } from '../specification/error/name-with-trailing-space.error.js';
import { OrganisationSpecificationError } from '../specification/error/organisation-specification.error.js';
import { RelationshipSearchUnsupportedOrganisationTypeError } from '../specification/error/relationship-search-unsupported-organisation-type.error.js';
import { OrganisationsOnDifferentSubtreesError } from '../specification/error/organisations-on-different-subtrees.error.js';
import { SchuleKennungEindeutigError } from '../specification/error/schule-kennung-eindeutig.error.js';
import { SchuleUnterTraegerError } from '../specification/error/schule-unter-traeger.error.js';
import { SchultraegerNameEindeutigError } from '../specification/error/SchultraegerNameEindeutigError.js';
import { TraegerUnterRootChildError } from '../specification/error/traeger-unter-root-child.error.js';
import { ZyklusInOrganisationenError } from '../specification/error/zyklus-in-organisationen.error.js';
import { KennungRequiredForSchule } from '../specification/kennung-required-for-schule.js';
import { KlasseNurVonSchuleAdministriert } from '../specification/klasse-nur-von-schule-administriert.js';
import { KlassenNameAnSchuleEindeutig } from '../specification/klassen-name-an-schule-eindeutig.js';
import { NameRequiredForSchule } from '../specification/name-required-for-schule.js';
import { OrganisationsOnSameSubtree } from '../specification/organisations-on-same-subtree.js';
import { SchuleKennungEindeutig } from '../specification/schule-kennung-eindeutig.js';
import { SchuleUnterTraeger } from '../specification/schule-unter-traeger.js';
import { TraegerNameUniqueInSubtree } from '../specification/traeger-name-unique-in-subtree.js';
import { TraegerUnterRootChild } from '../specification/traeger-unter-root-child.js';
import { ZyklusInOrganisationen } from '../specification/zyklus-in-organisationen.js';
import { OrganisationZuordnungVerschiebenError } from './organisation-zuordnung-verschieben.error.js';
import { OrganisationsTyp } from './organisation.enums.js';
import { Organisation, Organisationsbeziehung, OrganisationsbeziehungWithOrganisationen } from './organisation.js';
import { OrganisationsbeziehungsTyp } from './organisationsbeziehungs-typ.enum.js';
import { SchulaufsichtQuelleSchuleZielBehoerde } from '../specification/relations/schulaufsicht-quelle-schule-ziel-behoerde.js';
import { SchulaufsichtSchuleUndAufsichtSelberBaum } from '../specification/relations/schulaufsicht-schule-und-aufsicht-selber-baum.js';
import { SchultraegerQuelleSchuleZielTraeger } from '../specification/relations/schultraeger-quelle-schule-ziel-traeger.js';
import { SchultraegerSchuleHatExaktEinenTraeger } from '../specification/relations/schultraeger-schule-hat-exakt-einen-traeger.js';
import { SchultraegerSchuleUndTraegerSelberBaum } from '../specification/relations/schultraeger-schule-und-traeger-selber-baum.js';
import { SchulaufsichtQuelleSchuleZielBehoerdeError } from '../specification/relations/error/schulaufsicht-quelle-schule-ziel-behoerde.error.js';
import { SchulaufsichtSchuleUndAufsichtSelberBaumError } from '../specification/relations/error/schulaufsicht-schule-und-aufsicht-selber-baum.error.js';
import { SchultraegerQuelleSchuleZielTraegerError } from '../specification/relations/error/schultraeger-quelle-schule-ziel-traeger.error.js';
import { SchultraegerSchuleHatExaktEinenTraegerError } from '../specification/relations/error/schultraeger-schule-hat-exakt-einen-traeger.error.js';
import { SchultraegerSchuleUndTraegerSelberBaumError } from '../specification/relations/error/schultraeger-schule-und-traeger-selber-baum.error.js';

export type UpdateOrganisationData = Pick<Organisation<true>, 'id'> &
    Partial<Pick<Organisation<true>, 'name' | 'emailAdress' | 'version'>>;

@Injectable()
export class OrganisationService {
    public constructor(
        private readonly logger: ClassLogger,
        private readonly organisationRepo: OrganisationRepository,
    ) {}

    private async logCreation(
        permissions: IPersonPermissions,
        organisation: Organisation<boolean>,
        error?: Error,
    ): Promise<void> {
        if (organisation.typ === OrganisationsTyp.KLASSE) {
            if (organisation.zugehoerigZu) {
                const school: Option<Organisation<true>> = await this.organisationRepo.findById(
                    organisation.zugehoerigZu,
                );
                const schoolName: string = school?.name ?? 'SCHOOL_NOT_FOUND';
                if (error) {
                    this.logger.error(
                        `Admin: ${permissions.personFields.id}) hat versucht eine neue Klasse ${organisation.name} (${schoolName}) anzulegen. Fehler: ${error.message}`,
                    );
                } else {
                    this.logger.info(
                        `Admin: ${permissions.personFields.id}) hat eine neue Klasse angelegt: ${organisation.name} (${schoolName}).`,
                    );
                }
            }
        }
        if (organisation.typ === OrganisationsTyp.SCHULE) {
            if (error) {
                this.logger.error(
                    `Admin: ${permissions.personFields.id}) hat versucht eine neue Schule ${organisation.name} anzulegen. Fehler: ${error.message}`,
                );
            } else {
                this.logger.info(
                    `Admin: ${permissions.personFields.id}) hat eine neue Schule angelegt: ${organisation.name}.`,
                );
            }
        }
    }

    private async logUpdate(
        permissions: IPersonPermissions,
        organisation: Organisation<boolean>,
        error?: Error,
    ): Promise<void> {
        if (organisation.typ === OrganisationsTyp.KLASSE) {
            if (organisation.zugehoerigZu) {
                const school: Option<Organisation<true>> = await this.organisationRepo.findById(
                    organisation.zugehoerigZu,
                );
                let schoolName: string = 'SCHOOL_NOT_FOUND';
                if (school) {
                    if (school.name) {
                        schoolName = school.name;
                    }
                }

                if (error) {
                    this.logger.error(
                        `Admin: ${permissions.personFields.id}) hat versucht eine Klasse ${organisation.name} (${schoolName}) zu verändern. Fehler: ${error.message}`,
                    );
                } else {
                    this.logger.info(
                        `Admin: ${permissions.personFields.id}) hat eine Klasse geändert: ${organisation.name} (${schoolName}).`,
                    );
                }
            }
        }
        if (organisation.typ === OrganisationsTyp.SCHULE) {
            if (error) {
                this.logger.error(
                    `Admin: ${permissions.personFields.id}) hat versucht eine Schule ${organisation.name} zu verändern. Fehler: ${error.message}`,
                );
            } else {
                this.logger.info(
                    `Admin: ${permissions.personFields.id}) hat eine Schule geändert: ${organisation.name}.`,
                );
            }
        }
    }

    public async createOrganisation(
        organisationDo: Organisation<false>,
        permissions: IPersonPermissions,
    ): Promise<Result<Organisation<true>, DomainError>> {
        const kennungError: DomainError | undefined = this.validateKennungForTyp(
            organisationDo.typ,
            organisationDo.kennung,
        );
        if (kennungError) {
            return { ok: false, error: kennungError };
        }

        const referenceError: DomainError | undefined = await this.validateOrganisationReferences(organisationDo);
        if (referenceError) {
            await this.logCreation(permissions, organisationDo, referenceError);

            return { ok: false, error: referenceError };
        }

        const validationError: DomainError | undefined = await this.validateOrganisation(organisationDo);
        if (validationError) {
            await this.logCreation(permissions, organisationDo, validationError);

            return { ok: false, error: validationError };
        }

        const schulSpecificationsError: DomainError | undefined =
            await this.validateSchulSpecifications(organisationDo);
        if (schulSpecificationsError) {
            await this.logCreation(permissions, organisationDo, schulSpecificationsError);

            return { ok: false, error: schulSpecificationsError };
        }

        const schultraegerResult: Result<void, DomainError> =
            await this.validateSchultraegerSpecifications(organisationDo);
        if (!schultraegerResult.ok) {
            await this.logCreation(permissions, organisationDo, schultraegerResult.error);

            return { ok: false, error: schultraegerResult.error };
        }

        const behoerdenResult: Result<void, DomainError> = await this.validateBehoerdenSpecifications(organisationDo);
        if (!behoerdenResult.ok) {
            await this.logCreation(permissions, organisationDo, behoerdenResult.error);

            return { ok: false, error: behoerdenResult.error };
        }

        const organisation: Organisation<true> | OrganisationSpecificationError =
            await this.organisationRepo.save(organisationDo);
        if (organisation instanceof Organisation) {
            await this.logCreation(permissions, organisation);

            return { ok: true, value: organisation };
        }

        const error: DomainError = new EntityCouldNotBeCreated(`Organization could not be created`);
        await this.logCreation(permissions, organisationDo, error);

        return { ok: false, error: error };
    }

    public async updateOrganisation(
        updateData: UpdateOrganisationData,
        permissions: IPersonPermissions,
    ): Promise<Result<Organisation<true>, DomainError>> {
        const permissionErrorResult: Result<never, MissingPermissionsError> = {
            ok: false,
            error: new MissingPermissionsError('Not authorized to manage this organisation'),
        };
        const organisationDo: Option<Organisation<true>> = await this.organisationRepo.findById(updateData.id);
        if (!organisationDo) {
            return { ok: false, error: new EntityNotFoundError('Organisation', updateData.id) };
        }

        const hasOrgVerwaltenRechtAtSource: boolean = await this.checkSourcePermisson(organisationDo, permissions);
        if (!hasOrgVerwaltenRechtAtSource) {
            return permissionErrorResult;
        }

        if (updateData.emailAdress !== undefined && organisationDo.typ !== OrganisationsTyp.SCHULE) {
            return { ok: false, error: new EmailAdressOnOrganisationTypError() };
        }
        if (organisationDo.typ === OrganisationsTyp.KLASSE || organisationDo.typ === OrganisationsTyp.TRAEGER) {
            if (updateData.name === undefined) {
                return { ok: false, error: new EntityCouldNotBeUpdated('Organisation', organisationDo.id) };
            }
            if (organisationDo.typ === OrganisationsTyp.KLASSE) {
                if (!NameValidator.hasLetterOrNumber(updateData.name)) {
                    return { ok: false, error: new KlasseWithoutNumberOrLetterError() };
                }
                if (!(await new KlasseNurVonSchuleAdministriert(this.organisationRepo).isSatisfiedBy(organisationDo))) {
                    return { ok: false, error: new KlasseNurVonSchuleAdministriertError(organisationDo.id) };
                }
            }
            const renamed: Organisation<true> | DomainError = await this.organisationRepo.updateOrganisationName(
                organisationDo.id,
                updateData.name,
                updateData.version ?? organisationDo.version,
                permissions,
            );
            return renamed instanceof DomainError ? { ok: false, error: renamed } : { ok: true, value: renamed };
        }
        if (updateData.name !== undefined) {
            organisationDo.name = updateData.name;
        }
        if (updateData.emailAdress !== undefined) {
            organisationDo.emailAdress = updateData.emailAdress;
        }
        if (updateData.version !== undefined) {
            organisationDo.setVersionForUpdate(updateData.version);
        }
        organisationDo.updatedAt = new Date();

        const cycleError: DomainError | undefined = await this.validateOrganisationCycles(organisationDo);
        if (cycleError) {
            await this.logUpdate(permissions, organisationDo, cycleError);
            return { ok: false, error: cycleError };
        }

        const referenceError: DomainError | undefined = await this.validateOrganisationReferences(organisationDo);
        if (referenceError) {
            await this.logUpdate(permissions, organisationDo, referenceError);
            return { ok: false, error: referenceError };
        }

        const validationError: DomainError | undefined = await this.validateOrganisation(organisationDo);
        if (validationError) {
            await this.logUpdate(permissions, organisationDo, validationError);
            return { ok: false, error: validationError };
        }

        const schulSpecificationsError: DomainError | undefined =
            await this.validateSchulSpecifications(organisationDo);
        if (schulSpecificationsError) {
            await this.logUpdate(permissions, organisationDo, schulSpecificationsError);
            return { ok: false, error: schulSpecificationsError };
        }

        const behoerdenResult: Result<void, DomainError> = await this.validateBehoerdenSpecifications(organisationDo);
        if (!behoerdenResult.ok) {
            await this.logUpdate(permissions, organisationDo, behoerdenResult.error);
            return { ok: false, error: behoerdenResult.error };
        }

        const organisation: Organisation<true> | OrganisationSpecificationError =
            await this.organisationRepo.save(organisationDo);
        if (organisation instanceof Organisation) {
            await this.logUpdate(permissions, organisation);
            return { ok: true, value: organisation };
        }

        const error: DomainError = new EntityCouldNotBeUpdated(`Organization could not be updated`, organisationDo.id);
        await this.logUpdate(permissions, organisationDo, error);
        return {
            ok: false,
            error: error,
        };
    }

    private validateKennungForTyp(
        typ: OrganisationsTyp | undefined,
        kennung: string | undefined,
    ): DomainError | undefined {
        if (kennung !== undefined && kennung !== null && typ !== OrganisationsTyp.SCHULE) {
            return new KennungOnlyForSchuleError();
        }
        return undefined;
    }

    private checkSourcePermisson(organisation: Organisation<true>, permissions: IPersonPermissions): Promise<boolean> {
        return permissions.hasOrgVerwaltenRechtAtOrga(organisation.typ, organisation.administriertVon);
    }

    private async validateOrganisationCycles(organisationDo: Organisation<true>): Promise<DomainError | undefined> {
        if (
            organisationDo.administriertVon === organisationDo.id ||
            organisationDo.zugehoerigZu === organisationDo.id ||
            (await new ZyklusInOrganisationen(this.organisationRepo).isSatisfiedBy(organisationDo))
        ) {
            return new ZyklusInOrganisationenError(organisationDo.id);
        }

        return undefined;
    }

    private async validateOrganisationReferences(
        organisationDo: Organisation<boolean>,
    ): Promise<DomainError | undefined> {
        if (organisationDo.administriertVon && !(await this.organisationRepo.exists(organisationDo.administriertVon))) {
            return new EntityNotFoundError('Organisation', organisationDo.administriertVon);
        }

        if (organisationDo.zugehoerigZu && !(await this.organisationRepo.exists(organisationDo.zugehoerigZu))) {
            return new EntityNotFoundError('Organisation', organisationDo.zugehoerigZu);
        }

        return undefined;
    }

    // Shared validation pipeline for create and update; returns the first failing validation's error, if any.
    private async validateOrganisation(organisationDo: Organisation<boolean>): Promise<DomainError | undefined> {
        const fieldNamesError: void | DomainError = this.validateFieldNames(organisationDo);
        if (fieldNamesError) {
            return fieldNamesError;
        }

        const emailResult: Result<void, DomainError> = await this.validateEmailAddressOnOrganisationTyp(organisationDo);
        if (!emailResult.ok) {
            return emailResult.error;
        }

        const klassenResult: Result<boolean, DomainError> = await this.validateKlassenSpecifications(organisationDo);
        if (!klassenResult.ok) {
            return klassenResult.error;
        }

        return undefined;
    }

    private async validateSchulSpecifications(organisationDo: Organisation<boolean>): Promise<DomainError | undefined> {
        const kennungResult: Result<void, DomainError> = await this.validateKennungRequiredForSchule(organisationDo);
        if (!kennungResult.ok) {
            return kennungResult.error;
        }

        const nameResult: Result<void, DomainError> = await this.validateNameRequiredForSchule(organisationDo);
        if (!nameResult.ok) {
            return nameResult.error;
        }

        const kennungUniqueResult: Result<void, DomainError> = await this.validateSchuleKennungUnique(organisationDo);
        if (!kennungUniqueResult.ok) {
            return kennungUniqueResult.error;
        }
        return undefined;
    }

    private async validateEmailAddressOnOrganisationTyp(
        organisation: Organisation<boolean>,
    ): Promise<Result<void, DomainError>> {
        const emailAdressOnOrganisationTyp: EmailAdressOnOrganisationTyp = new EmailAdressOnOrganisationTyp();
        if (!(await emailAdressOnOrganisationTyp.isSatisfiedBy(organisation))) {
            return { ok: false, error: new EmailAdressOnOrganisationTypError() };
        }
        return { ok: true, value: undefined };
    }

    private async validateKennungRequiredForSchule(
        organisation: Organisation<boolean>,
    ): Promise<Result<void, DomainError>> {
        const kennungRequiredForSchule: KennungRequiredForSchule = new KennungRequiredForSchule();
        if (!(await kennungRequiredForSchule.isSatisfiedBy(organisation))) {
            return { ok: false, error: new KennungRequiredForSchuleError() };
        }

        return { ok: true, value: undefined };
    }

    private async validateNameRequiredForSchule(
        organisation: Organisation<boolean>,
    ): Promise<Result<void, DomainError>> {
        const nameRequiredForSchule: NameRequiredForSchule = new NameRequiredForSchule();
        if (!(await nameRequiredForSchule.isSatisfiedBy(organisation))) {
            return { ok: false, error: new NameRequiredForSchuleError() };
        }

        return { ok: true, value: undefined };
    }

    private async validateSchuleKennungUnique(organisation: Organisation<boolean>): Promise<Result<void, DomainError>> {
        const schuleKennungEindeutig: SchuleKennungEindeutig = new SchuleKennungEindeutig(this.organisationRepo);
        if (!(await schuleKennungEindeutig.isSatisfiedBy(organisation))) {
            return { ok: false, error: new SchuleKennungEindeutigError() };
        }

        return { ok: true, value: undefined };
    }

    public async findOrganisationById(id: string): Promise<Result<Organisation<true>, DomainError>> {
        const organisation: Option<Organisation<true>> = await this.organisationRepo.findById(id);
        if (organisation) {
            return { ok: true, value: organisation };
        }
        return { ok: false, error: new EntityNotFoundError('Organization', id) };
    }

    public async setZugehoerigZu(
        parentId: string,
        childId: string,
        permissions: IPersonPermissions,
    ): Promise<Result<void, DomainError>> {
        const orgas: Map<OrganisationID, Organisation<true>> = await this.organisationRepo.findByIds([
            childId,
            parentId,
        ]);

        const childOrga: Option<Organisation<true>> = orgas.get(childId);
        const newParentOrga: Option<Organisation<true>> = orgas.get(parentId);

        if (!childOrga || !childOrga.zugehoerigZu) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisation', childId),
            };
        }

        if (!newParentOrga) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisation', parentId),
            };
        }

        // Check Systemrechte
        const hasSystemrechteAtParentOrgas: boolean = await Promise.all([
            permissions.hasSystemrechtAtOrganisation(childOrga.zugehoerigZu, RollenSystemRecht.SCHULTRAEGER_VERWALTEN), // Check at old parent
            permissions.hasSystemrechtAtOrganisation(parentId, RollenSystemRecht.SCHULTRAEGER_VERWALTEN), // Check at new parent
        ]).then((v: boolean[]) => v.every(Boolean));

        if (!hasSystemrechteAtParentOrgas) {
            return {
                ok: false,
                error: new MissingPermissionsError('Not allowed to edit organisations'),
            };
        }

        // Check child orga type
        if (childOrga.typ !== OrganisationsTyp.SCHULE) {
            return {
                ok: false,
                error: new OrganisationZuordnungVerschiebenError(childId, childOrga.typ),
            };
        }

        // MUST be called before zugehoerigZu is altered
        const validationResult: Result<boolean, DomainError> = await this.validateZugehoerigZu(
            childOrga,
            newParentOrga,
        );
        if (!validationResult.ok) {
            return { ok: false, error: validationResult.error };
        }

        childOrga.zugehoerigZu = parentId;

        try {
            await this.organisationRepo.save(childOrga);
            return { ok: true, value: undefined };
        } catch (e) {
            this.logger.logUnknownAsError('Could not update organisation', e);
            return { ok: false, error: new EntityCouldNotBeUpdated('Organisation', childId) };
        }
    }

    private async validateZugehoerigZu(
        childOrganisation: Organisation<true>,
        parentOrganisation: Organisation<true>,
    ): Promise<Result<boolean, OrganisationSpecificationError>> {
        //check version from DB before zugehoerigZu is altered
        const organisationsOnSameSubtree: boolean = await new OrganisationsOnSameSubtree(
            this.organisationRepo,
        ).isSatisfiedBy([childOrganisation, parentOrganisation]);
        if (!organisationsOnSameSubtree) {
            return {
                ok: false,
                error: new OrganisationsOnDifferentSubtreesError(),
            };
        }

        childOrganisation.zugehoerigZu = parentOrganisation.id;

        const validateStructureSpecifications: Result<boolean, OrganisationSpecificationError> =
            await this.validateStructureSpecifications(childOrganisation);
        if (!validateStructureSpecifications.ok) {
            return { ok: false, error: validateStructureSpecifications.error };
        }

        return { ok: true, value: true };
    }

    private async validateKlassenSpecifications(
        childOrganisation: Organisation<boolean>,
    ): Promise<Result<boolean, OrganisationSpecificationError>> {
        const klasseNurVonSchuleAdministriert: KlasseNurVonSchuleAdministriert = new KlasseNurVonSchuleAdministriert(
            this.organisationRepo,
        );
        if (!(await klasseNurVonSchuleAdministriert.isSatisfiedBy(childOrganisation))) {
            return { ok: false, error: new KlasseNurVonSchuleAdministriertError(childOrganisation.id ?? undefined) };
        }
        const klassenNameAnSchuleEindeutig: KlassenNameAnSchuleEindeutig = new KlassenNameAnSchuleEindeutig(
            this.organisationRepo,
        );
        if (!(await klassenNameAnSchuleEindeutig.isSatisfiedBy(childOrganisation))) {
            return { ok: false, error: new KlassenNameAnSchuleEindeutigError(childOrganisation.id ?? undefined) };
        }
        return { ok: true, value: true };
    }

    private async validateSchultraegerSpecifications(
        organisationDo: Organisation<false, false>,
    ): Promise<Result<void, DomainError>> {
        // Only validate for Schulträger
        if (organisationDo.typ !== OrganisationsTyp.TRAEGER) {
            return { ok: true, value: undefined };
        }

        const traegerUnterRootChild: TraegerUnterRootChild<false, false> = new TraegerUnterRootChild(
            this.organisationRepo,
        );
        if (!(await traegerUnterRootChild.isSatisfiedBy(organisationDo))) {
            return {
                ok: false,
                error: new TraegerUnterRootChildError(organisationDo.id ?? undefined),
            };
        }

        const traegerNameUniqueInSubtree: TraegerNameUniqueInSubtree<false, false> = new TraegerNameUniqueInSubtree(
            this.organisationRepo,
        );
        if (!(await traegerNameUniqueInSubtree.isSatisfiedBy(organisationDo))) {
            return {
                ok: false,
                error: new SchultraegerNameEindeutigError(organisationDo.id ?? undefined),
            };
        }

        return { ok: true, value: undefined };
    }

    private async validateBehoerdenSpecifications(
        organisationDo: Organisation<boolean>,
    ): Promise<Result<void, DomainError>> {
        if (!organisationDo.isBehoerde()) {
            return { ok: true, value: undefined };
        }

        const behoerdeAdministriertVon: BehoerdeAdministriertVon = new BehoerdeAdministriertVon(this.organisationRepo);
        const isBehoerdeAdministriertVonSatisfied: boolean =
            await behoerdeAdministriertVon.isSatisfiedBy(organisationDo);
        if (!isBehoerdeAdministriertVonSatisfied) {
            return { ok: false, error: new BehoerdeAdministriertVonError(organisationDo.id ?? undefined) };
        }

        const behoerdeNameEindeutig: BehoerdeNameUnique = new BehoerdeNameUnique(this.organisationRepo);
        const isBehoerdeNameEindeutigSatisfied: boolean = await behoerdeNameEindeutig.isSatisfiedBy(organisationDo);
        if (!isBehoerdeNameEindeutigSatisfied) {
            return { ok: false, error: new BehoerdeNameEindeutigError(organisationDo.id ?? undefined) };
        }

        return { ok: true, value: undefined };
    }

    private async validateStructureSpecifications(
        childOrganisation: Organisation<true>,
    ): Promise<Result<boolean, OrganisationSpecificationError>> {
        const schuleUnterTraeger: SchuleUnterTraeger = new SchuleUnterTraeger(this.organisationRepo);
        if (!(await schuleUnterTraeger.isSatisfiedBy(childOrganisation))) {
            return { ok: false, error: new SchuleUnterTraegerError(childOrganisation.id) };
        }
        const zyklusInOrganisationen: ZyklusInOrganisationen = new ZyklusInOrganisationen(this.organisationRepo);
        if (await zyklusInOrganisationen.isSatisfiedBy(childOrganisation)) {
            return { ok: false, error: new ZyklusInOrganisationenError(childOrganisation.id) };
        }
        return { ok: true, value: true };
    }

    private validateFieldNames(organisation: Organisation<boolean>): void | OrganisationSpecificationError {
        if (
            organisation.name &&
            organisation.typ === OrganisationsTyp.KLASSE &&
            !NameValidator.hasLetterOrNumber(organisation.name)
        ) {
            return new KlasseWithoutNumberOrLetterError();
        }

        if (organisation.name && !NameValidator.isNameValid(organisation.name)) {
            return new NameForOrganisationWithTrailingSpaceError();
        }

        if (organisation.kennung && !NameValidator.isNameValid(organisation.kennung)) {
            return new KennungForOrganisationWithTrailingSpaceError();
        }

        return undefined;
    }

    private async validateSpecificationsForOrganisationsbeziehung(
        organisationsbeziehung: Organisationsbeziehung<false>,
    ): Promise<OrganisationSpecificationError | undefined> {
        if (organisationsbeziehung.typ === OrganisationsbeziehungsTyp.SCHULAUFSICHT) {
            const schulaufsichtQuelleSchuleZielBehoerde: SchulaufsichtQuelleSchuleZielBehoerde =
                new SchulaufsichtQuelleSchuleZielBehoerde(this.organisationRepo);
            const schulaufsichtSchuleUndAufsichtSelberBaum: SchulaufsichtSchuleUndAufsichtSelberBaum =
                new SchulaufsichtSchuleUndAufsichtSelberBaum(this.organisationRepo);
            if (!(await schulaufsichtQuelleSchuleZielBehoerde.isSatisfiedBy(organisationsbeziehung))) {
                return new SchulaufsichtQuelleSchuleZielBehoerdeError(organisationsbeziehung.quellOrganisationId);
            }
            if (!(await schulaufsichtSchuleUndAufsichtSelberBaum.isSatisfiedBy(organisationsbeziehung))) {
                return new SchulaufsichtSchuleUndAufsichtSelberBaumError(organisationsbeziehung.quellOrganisationId);
            }
        }
        if (organisationsbeziehung.typ === OrganisationsbeziehungsTyp.SCHULTRAEGER) {
            const schultraegerQuelleSchuleZielTraeger: SchultraegerQuelleSchuleZielTraeger =
                new SchultraegerQuelleSchuleZielTraeger(this.organisationRepo);
            const schultraegerSchuleHatExaktEinenTraeger: SchultraegerSchuleHatExaktEinenTraeger =
                new SchultraegerSchuleHatExaktEinenTraeger(this.organisationRepo);
            const schultraegerSchuleUndTraegerSelberBaum: SchultraegerSchuleUndTraegerSelberBaum =
                new SchultraegerSchuleUndTraegerSelberBaum(this.organisationRepo);
            if (!(await schultraegerQuelleSchuleZielTraeger.isSatisfiedBy(organisationsbeziehung))) {
                return new SchultraegerQuelleSchuleZielTraegerError(organisationsbeziehung.quellOrganisationId);
            }
            if (!(await schultraegerSchuleHatExaktEinenTraeger.isSatisfiedBy(organisationsbeziehung))) {
                return new SchultraegerSchuleHatExaktEinenTraegerError(organisationsbeziehung.quellOrganisationId);
            }
            if (!(await schultraegerSchuleUndTraegerSelberBaum.isSatisfiedBy(organisationsbeziehung))) {
                return new SchultraegerSchuleUndTraegerSelberBaumError(organisationsbeziehung.quellOrganisationId);
            }
        }

        return undefined;
    }

    public async findAllAdministriertVon(
        parentOrganisationID: string,
        searchFilter?: string,
        offset?: number,
        limit?: number,
    ): Promise<Paged<Organisation<true>>> {
        const scope: OrganisationScope = new OrganisationScope()
            .setScopeWhereOperator(ScopeOperator.AND)
            .findAdministrierteVon(parentOrganisationID)
            .searchStringAdministriertVon(searchFilter)
            .paged(offset, limit);

        const [organisations, total]: Counted<Organisation<true>> = await this.organisationRepo.findBy(scope);

        return {
            total,
            offset: offset ?? 0,
            limit: limit ?? total,
            items: organisations,
            pageTotal: organisations.length,
        };
    }

    public async findAllZugehoerigZu(
        parentOrganisationID: string,
        offset?: number,
        limit?: number,
    ): Promise<Paged<Organisation<true>>> {
        const scope: OrganisationScope = new OrganisationScope()
            .findZugehoerigeZu(parentOrganisationID)
            .paged(offset, limit);

        const [organisations, total]: Counted<Organisation<true>> = await this.organisationRepo.findBy(scope);

        return {
            total,
            offset: offset ?? 0,
            limit: limit ?? total,
            items: organisations,
            pageTotal: organisations.length,
        };
    }

    public async findOrganisationByIdAndAnyMatchingPermissions(
        permissions: IPersonPermissions,
        organisationId: OrganisationID,
    ): Promise<Result<Organisation<true>, EntityNotFoundError | MissingPermissionsError>> {
        const [organisations]: [Organisation<true>[], total: number, pageTotal: number] =
            await this.organisationRepo.findAuthorized(
                permissions,
                [
                    RollenSystemRecht.SCHULTRAEGER_VERWALTEN,
                    RollenSystemRecht.SCHULEN_VERWALTEN,
                    RollenSystemRecht.KLASSEN_VERWALTEN,
                    RollenSystemRecht.BEHOERDEN_VERWALTEN,
                ],
                { organisationIds: [organisationId], limit: 1, matchAllSystemrechte: false },
            );
        const organisation: Option<Organisation<true>> = organisations[0];
        if (organisation?.id !== organisationId) {
            return { ok: false, error: new EntityNotFoundError('Organisation', organisationId) };
        }

        const systemrecht: Option<RollenSystemRecht> = this.findSystemRechtForOrganisationsTyp(organisation.typ);
        if (!systemrecht) {
            return {
                ok: false,
                error: new MissingPermissionsError('Permission to manage organisation does not exist'),
            };
        }

        if (await permissions.hasSystemrechtAtOrganisation(organisationId, systemrecht)) {
            return {
                ok: true,
                value: organisation,
            };
        } else {
            return { ok: false, error: new MissingPermissionsError('Not permitted to manage organisation') };
        }
    }

    public async findOrganisationsbeziehungen(
        organisationId: OrganisationID,
        options: OrganisationsbeziehungSearchOptions,
    ): Promise<Result<Paged<OrganisationsbeziehungWithOrganisationen>, DomainError>> {
        if (!(await this.organisationRepo.exists(organisationId))) {
            return { ok: false, error: new EntityNotFoundError('Organisation', organisationId) };
        }

        const [items, total]: Counted<OrganisationsbeziehungWithOrganisationen> =
            await this.organisationRepo.findOrganisationsbeziehungen(organisationId, options);

        return {
            ok: true,
            value: {
                total,
                offset: options.offset ?? 0,
                limit: options.limit ?? total,
                items,
                pageTotal: items.length,
            },
        };
    }

    public async searchOrganisationsForRelationships(
        organisationId: OrganisationID,
        options: Pick<OrganisationSearchOptions, 'searchString' | 'offset' | 'limit'>,
        permissions: IPersonPermissions,
    ): Promise<Result<Paged<Organisation<true>>, DomainError>> {
        const contextOrganisationResult: Result<
            Organisation<true, false>,
            EntityNotFoundError | MissingPermissionsError
        > = await this.findOrganisationWithManagePermission(permissions, organisationId);
        if (!contextOrganisationResult.ok) {
            return contextOrganisationResult;
        }

        let candidateType: OrganisationsTyp;
        let candidateSystemrecht: RollenSystemRecht;
        switch (contextOrganisationResult.value.typ) {
            case OrganisationsTyp.SCHULE:
                candidateType = OrganisationsTyp.BEHOERDE;
                candidateSystemrecht = RollenSystemRecht.BEHOERDEN_VERWALTEN;
                break;
            case OrganisationsTyp.BEHOERDE:
            case OrganisationsTyp.TRAEGER:
                candidateType = OrganisationsTyp.SCHULE;
                candidateSystemrecht = RollenSystemRecht.SCHULEN_VERWALTEN;
                break;
            default:
                return {
                    ok: false,
                    error: new RelationshipSearchUnsupportedOrganisationTypeError(
                        organisationId,
                        contextOrganisationResult.value.typ,
                    ),
                };
        }

        const [exclusions, subtreeRootId]: [
            Pick<OrganisationSearchOptions, 'excludeOrganisationIds' | 'excludeSchoolsWithSchultraegerRelationship'>,
            OrganisationID,
        ] = await Promise.all([
            this.findRelationshipCandidateExclusions(organisationId, contextOrganisationResult.value.typ),
            this.organisationRepo.findOrganisationSubtreeRootId(organisationId),
        ]);

        const searchOptions: OrganisationSearchOptions = {
            typ: candidateType,
            searchString: options.searchString,
            offset: options.offset,
            limit: options.limit,
            administriertVon: [subtreeRootId],
            getChildrenRecursively: true,
            ...exclusions,
        };
        const [items, total, pageTotal]: [Organisation<true>[], number, number] =
            await this.organisationRepo.findAuthorized(permissions, [candidateSystemrecht], searchOptions);

        return {
            ok: true,
            value: {
                total,
                offset: options.offset ?? 0,
                limit: options.limit ?? total,
                items,
                pageTotal,
            },
        };
    }

    private async findRelationshipCandidateExclusions(
        organisationId: OrganisationID,
        organisationType: OrganisationsTyp,
    ): Promise<
        Pick<OrganisationSearchOptions, 'excludeOrganisationIds' | 'excludeSchoolsWithSchultraegerRelationship'>
    > {
        const excludedOrganisationIds: Set<OrganisationID> = new Set(
            await this.organisationRepo.findRelatedOrganisationIds(organisationId),
        );
        excludedOrganisationIds.add(organisationId);

        return {
            excludeOrganisationIds: [...excludedOrganisationIds],
            ...(organisationType === OrganisationsTyp.TRAEGER
                ? { excludeSchoolsWithSchultraegerRelationship: true }
                : {}),
        };
    }

    public async createOrganisationsbeziehung(
        quellOrganisationId: OrganisationID,
        zielOrganisationId: OrganisationID,
        typ: OrganisationsbeziehungsTyp,
        permissions: IPersonPermissions,
    ): Promise<Result<Organisationsbeziehung<true>, DomainError>> {
        const quellOrganisation: Option<Organisation<true, true>> =
            await this.organisationRepo.findByIdWithRelationships(quellOrganisationId);
        if (!quellOrganisation) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisation', quellOrganisationId),
            };
        }

        const quellPermissionResult: Result<void, MissingPermissionsError> = await this.checkManagePermission(
            permissions,
            quellOrganisation,
        );
        if (!quellPermissionResult.ok) {
            return quellPermissionResult;
        }

        const zielOrganisationResult: Result<
            Organisation<true, false>,
            EntityNotFoundError | MissingPermissionsError
        > = await this.findOrganisationWithManagePermission(permissions, zielOrganisationId);
        if (!zielOrganisationResult.ok) {
            return zielOrganisationResult;
        }

        const organisationsbeziehung: Organisationsbeziehung<false> = quellOrganisation.addOrganisationsbeziehung(
            zielOrganisationId,
            typ,
        );

        const validationResultForSpecifications: DomainError | undefined =
            await this.validateSpecificationsForOrganisationsbeziehung(organisationsbeziehung);
        if (validationResultForSpecifications) {
            return {
                ok: false,
                error: validationResultForSpecifications,
            };
        }
        try {
            const persistedOrganisationsbeziehung: Organisationsbeziehung<true> =
                await this.organisationRepo.createOrganisationsbeziehung(organisationsbeziehung);

            return {
                ok: true,
                value: persistedOrganisationsbeziehung,
            };
        } catch (error: unknown) {
            this.logger.logUnknownAsError('Could not create Organisationsbeziehung', error);

            return {
                ok: false,
                error: new EntityCouldNotBeCreated('Organisationsbeziehung could not be created'),
            };
        }
    }

    public async deleteOrganisationsbeziehung(
        organisationsbeziehungId: string,
        permissions: IPersonPermissions,
    ): Promise<Result<void, DomainError>> {
        const organisationsbeziehung: Option<Organisationsbeziehung<true>> =
            await this.organisationRepo.findOrganisationsbeziehungById(organisationsbeziehungId);
        if (!organisationsbeziehung) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisationsbeziehung', organisationsbeziehungId),
            };
        }

        const quellOrganisation: Option<Organisation<true, true>> =
            await this.organisationRepo.findByIdWithRelationships(organisationsbeziehung.quellOrganisationId);
        if (!quellOrganisation) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisation', organisationsbeziehung.quellOrganisationId),
            };
        }

        const quellPermissionResult: Result<void, MissingPermissionsError> = await this.checkManagePermission(
            permissions,
            quellOrganisation,
        );
        if (!quellPermissionResult.ok) {
            return quellPermissionResult;
        }

        const zielOrganisationResult: Result<
            Organisation<true, false>,
            EntityNotFoundError | MissingPermissionsError
        > = await this.findOrganisationWithManagePermission(permissions, organisationsbeziehung.zielOrganisationId);
        if (!zielOrganisationResult.ok) {
            return zielOrganisationResult;
        }

        const removedOrganisationsbeziehung: Organisationsbeziehung<boolean> | undefined =
            quellOrganisation.removeOrganisationsbeziehung(organisationsbeziehungId);
        if (!removedOrganisationsbeziehung) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisationsbeziehung', organisationsbeziehungId),
            };
        }

        try {
            await this.organisationRepo.deleteOrganisationsbeziehung(organisationsbeziehungId);

            return {
                ok: true,
                value: undefined,
            };
        } catch (error: unknown) {
            this.logger.logUnknownAsError('Could not delete Organisationsbeziehung', error);

            return {
                ok: false,
                error: new EntityCouldNotBeUpdated(
                    'Organisationsbeziehung could not be deleted',
                    organisationsbeziehungId,
                ),
            };
        }
    }

    private findSystemRechtForOrganisationsTyp(typ?: OrganisationsTyp): Option<RollenSystemRecht> {
        switch (typ) {
            case OrganisationsTyp.TRAEGER:
                return RollenSystemRecht.SCHULTRAEGER_VERWALTEN;
            case OrganisationsTyp.SCHULE:
                return RollenSystemRecht.SCHULEN_VERWALTEN;
            case OrganisationsTyp.KLASSE:
                return RollenSystemRecht.KLASSEN_VERWALTEN;
            case OrganisationsTyp.BEHOERDE:
                return RollenSystemRecht.BEHOERDEN_VERWALTEN;
            default:
                return;
        }
    }

    private async findOrganisationWithManagePermission(
        permissions: IPersonPermissions,
        organisationId: OrganisationID,
    ): Promise<Result<Organisation<true, false>, EntityNotFoundError | MissingPermissionsError>> {
        const organisation: Option<Organisation<true, false>> = await this.organisationRepo.findById(organisationId);
        if (!organisation) {
            return {
                ok: false,
                error: new EntityNotFoundError('Organisation', organisationId),
            };
        }

        const permissionResult: Result<void, MissingPermissionsError> = await this.checkManagePermission(
            permissions,
            organisation,
        );
        if (!permissionResult.ok) {
            return permissionResult;
        }

        return {
            ok: true,
            value: organisation,
        };
    }

    private async checkManagePermission(
        permissions: IPersonPermissions,
        organisation: Organisation<true, boolean>,
    ): Promise<Result<void, MissingPermissionsError>> {
        const requiredSystemrecht: Option<RollenSystemRecht> = this.findSystemRechtForOrganisationsTyp(
            organisation.typ,
        );
        if (!requiredSystemrecht) {
            return {
                ok: false,
                error: new MissingPermissionsError('Permission to manage organisation does not exist'),
            };
        }

        const hasPermission: boolean = await permissions.hasSystemrechtAtOrganisation(
            organisation.id,
            requiredSystemrecht,
        );
        if (!hasPermission) {
            return {
                ok: false,
                error: new MissingPermissionsError('Not permitted to manage organisation'),
            };
        }

        return {
            ok: true,
            value: undefined,
        };
    }
}
