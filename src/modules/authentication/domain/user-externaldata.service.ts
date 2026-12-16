import { Injectable } from '@nestjs/common';
import { uniq } from 'lodash-es';
// invalid import
import { EmailAddressStatusEnum } from '../../../email/modules/core/persistence/email-address-status.entity.js';
import { DomainError } from '../../../shared/error/domain.error.js';
import { EntityNotFoundError } from '../../../shared/error/entity-not-found.error.js';
import { MissingPermissionsError } from '../../../shared/error/missing-permissions.error.js';
import { MultipleRollenartenError } from '../../../shared/error/multiple-rollenarten.error.js';
import { OrganisationID, PersonID, RolleID } from '../../../shared/types/index.js';
import { Err, Ok } from '../../../shared/util/result.js';
import { EmailResolverService } from '../../email-resolver/domain/email-resolver.service.js';
import { Organisation } from '../../organisation/domain/organisation.js';
import { OrganisationsTyp } from '../../organisation/domain/organisation.enums.js';
import { OrganisationRepository } from '../../organisation/persistence/organisation.repository.js';
import { Person } from '../../person/domain/person.js';
import { PersonRepository } from '../../person/persistence/person.repository.js';
import {
    DBiamPersonenkontextRepo,
    ErweiterterServiceProviderForPK,
    ExternalPkData,
} from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { RollenArt } from '../../rolle/domain/rolle.enums.js';
import { ServiceProvider } from '../../service-provider/domain/service-provider.js';

interface EmailAddressInfo {
    status: EmailAddressStatusEnum;
    address: string;
    oxLoginId: string;
}

type PermittedPersonenkontext = {
    dstNr?: string;
    rolleId: RolleID;
    rollenart: RollenArt;
    organisationId?: OrganisationID;
    organisationTyp?: OrganisationsTyp;
};

type PermittedPersonenkontextRequiredFields = Required<PermittedPersonenkontext>;

type OptionalEmailData = {
    emailAdresse?: string;
    oxLoginId?: string;
};

export type UserExternalData = OptionalEmailData & {
    personId: string;
    vorname: string;
    nachname: string;
    rollenart?: RollenArt;
    personenkontexte: Pick<PermittedPersonenkontextRequiredFields, 'dstNr' | 'rolleId'>[];
    schulenVonBehoerden?: string[];
};

@Injectable()
export class UserExternaldataService {
    public constructor(
        private readonly personenkontextRepo: DBiamPersonenkontextRepo,
        private readonly personRepository: PersonRepository,
        private readonly emailResolverService: EmailResolverService,
        private readonly organisationRepository: OrganisationRepository,
    ) {}

    public async getExternalData(
        keycloakSub: string,
        keycloakClientId: string,
        includeEmailAddress: boolean,
        includeSchulenVonBehoerden: boolean = false,
    ): Promise<Result<UserExternalData, DomainError>> {
        const person: Option<Person<true>> = await this.personRepository.findByKeycloakUserId(keycloakSub);
        if (!person) {
            return Err(new EntityNotFoundError('Person', keycloakSub));
        }

        const permittedPersonenkontexte: PermittedPersonenkontext[] = await this.findPermittedPersonenkontexte(
            person.id,
            keycloakClientId,
        );
        const permissionCheckResult: Result<void, MissingPermissionsError> = this.checkPermission(
            permittedPersonenkontexte,
            person.id,
            keycloakClientId,
        );
        if (!permissionCheckResult.ok) {
            return permissionCheckResult;
        }

        const rollenartResult: Result<RollenArt | undefined, MultipleRollenartenError> =
            this.getSingleRollenart(permittedPersonenkontexte);
        if (!rollenartResult.ok) {
            return rollenartResult;
        }

        const emailDataResult: Result<OptionalEmailData, DomainError> = await this.resolveEmailData(
            person.id,
            includeEmailAddress,
        );
        if (!emailDataResult.ok) {
            return emailDataResult;
        }

        const userExternalData: UserExternalData = {
            personId: person.id,
            vorname: person.vorname,
            nachname: person.familienname,
            rollenart: rollenartResult.value,
            personenkontexte: this.filterAndMapToPersonenkontexte(permittedPersonenkontexte),
            ...emailDataResult.value,
        };

        if (includeSchulenVonBehoerden) {
            userExternalData.schulenVonBehoerden = await this.findSchulenVonBehoerden(permittedPersonenkontexte);
        }

        return Ok(userExternalData);
    }

    // ----

    private async findSchulenVonBehoerden(permittedPersonenkontexte: PermittedPersonenkontext[]): Promise<string[]> {
        const behoerdenIds: OrganisationID[] = uniq(
            permittedPersonenkontexte.flatMap((pk: PermittedPersonenkontext) =>
                pk.organisationTyp === OrganisationsTyp.BEHOERDE && pk.organisationId ? [pk.organisationId] : [],
            ),
        );
        if (behoerdenIds.length === 0) {
            return [];
        }

        const childOrganisationen: Organisation<true>[] = await this.organisationRepository.findChildOrgasForIds(
            behoerdenIds,
            true,
        );
        const schulenMitSchulaufsicht: Organisation<true>[] =
            await this.organisationRepository.findSchulenMitSchulaufsichtVonBehoerden(behoerdenIds);

        return uniq(
            [...childOrganisationen, ...schulenMitSchulaufsicht].flatMap((orga: Organisation<true>) =>
                orga.typ === OrganisationsTyp.SCHULE && orga.kennung ? [orga.kennung] : [],
            ),
        );
    }

    private async findPermittedPersonenkontexte(
        personId: PersonID,
        keycloakClientId: string,
    ): Promise<PermittedPersonenkontext[]> {
        const [externalPkData, erweiterteSP]: [ExternalPkData[], ErweiterterServiceProviderForPK[]] = await Promise.all(
            [
                this.personenkontextRepo.findExternalPkData(personId),
                this.personenkontextRepo.findErweiterteSPByPersonId(personId),
            ],
        );

        const erweiterungenByPkId: Map<string, ServiceProvider<true>[]> = this.groupErweiterteSPByPkId(erweiterteSP);

        return this.filterPermittedPersonenkontexte(externalPkData, erweiterungenByPkId, keycloakClientId);
    }

    private checkPermission(
        permittedPersonenkontexte: PermittedPersonenkontext[],
        personId: PersonID,
        keycloakClientId: string,
    ): Result<void, MissingPermissionsError> {
        if (permittedPersonenkontexte.length === 0) {
            return Err(
                new MissingPermissionsError(
                    `Person ${personId} has no permission for Angebot with keycloakClientId ${keycloakClientId}`,
                ),
            );
        }

        return Ok(undefined);
    }

    private getSingleRollenart(
        permittedPersonenkontexte: PermittedPersonenkontext[],
    ): Result<RollenArt | undefined, MultipleRollenartenError> {
        const uniqueRollenarten: RollenArt[] = uniq(
            permittedPersonenkontexte.map((pk: PermittedPersonenkontext) => pk.rollenart),
        );
        if (uniqueRollenarten.length > 1) {
            return Err(new MultipleRollenartenError(uniqueRollenarten));
        }

        const singleRollenArt: RollenArt | undefined = uniqueRollenarten[0];

        return Ok(singleRollenArt);
    }

    private async resolveEmailData(
        personId: PersonID,
        includeEmailAddress: boolean,
    ): Promise<Result<OptionalEmailData, DomainError>> {
        if (!includeEmailAddress) {
            return Ok({});
        }

        const response: Result<EmailAddressInfo | undefined, DomainError> =
            await this.emailResolverService.findEmailBySpshPersonAsEmailAddressResponse(personId);
        if (!response.ok) {
            return response;
        }
        if (!response.value) {
            return Ok({});
        }

        const emailAdresse: string | undefined = this.isActiveEmail(response.value)
            ? response.value.address
            : undefined;
        const oxLoginId: string | undefined = this.isNotSuspendedEmail(response.value)
            ? response.value.oxLoginId
            : undefined;

        return Ok({
            emailAdresse: emailAdresse,
            oxLoginId: oxLoginId,
        });
    }

    private filterAndMapToPersonenkontexte(
        permittedPersonenkontexte: PermittedPersonenkontext[],
    ): Pick<PermittedPersonenkontextRequiredFields, 'dstNr' | 'rolleId'>[] {
        const result: Pick<PermittedPersonenkontextRequiredFields, 'dstNr' | 'rolleId'>[] = [];

        for (const pk of permittedPersonenkontexte) {
            if (pk.dstNr) {
                result.push({ dstNr: pk.dstNr, rolleId: pk.rolleId });
            }
        }

        return result;
    }

    // ----

    private filterPermittedPersonenkontexte(
        externalPkData: ExternalPkData[],
        erweiterungenByPkId: Map<string, ServiceProvider<true>[]>,
        keycloakClientId: string,
    ): PermittedPersonenkontext[] {
        const permittedPkData: ExternalPkData[] = externalPkData.filter((pk: ExternalPkData) =>
            this.isPermittedForAngebot(pk, erweiterungenByPkId.get(pk.pkId) ?? [], keycloakClientId),
        );

        const permittedPersonenkontexte: PermittedPersonenkontext[] = permittedPkData.map(
            (pk: ExternalPkData): PermittedPersonenkontext => ({
                dstNr: pk.kennung,
                rolleId: pk.rolleId,
                rollenart: pk.rollenart,
                organisationId: pk.organisationId,
                organisationTyp: pk.organisationTyp,
            }),
        );

        return permittedPersonenkontexte;
    }

    private groupErweiterteSPByPkId(
        erweiterteSP: ErweiterterServiceProviderForPK[],
    ): Map<string, ServiceProvider<true>[]> {
        const erweiterungenByPkId: Map<string, ServiceProvider<true>[]> = new Map();
        for (const erweiterung of erweiterteSP) {
            const serviceProviders: ServiceProvider<true>[] =
                erweiterungenByPkId.get(erweiterung.personenkontext.id) ?? [];
            serviceProviders.push(erweiterung.serviceProvider);
            erweiterungenByPkId.set(erweiterung.personenkontext.id, serviceProviders);
        }

        return erweiterungenByPkId;
    }

    private isActiveEmail(response: EmailAddressInfo): boolean {
        return response.status === EmailAddressStatusEnum.ACTIVE;
    }

    private isNotSuspendedEmail(response: EmailAddressInfo): boolean {
        return response.status !== EmailAddressStatusEnum.SUSPENDED;
    }

    // ----

    private isPermittedForAngebot(
        pk: ExternalPkData,
        erweiterteServiceProvider: ServiceProvider<true>[],
        keycloakClientId: string,
    ): boolean {
        const serviceProviders: ServiceProvider<true>[] = [...(pk.serviceProvider ?? []), ...erweiterteServiceProvider];

        return serviceProviders.some((sp: ServiceProvider<true>) => sp.keycloakClientId === keycloakClientId);
    }
}
