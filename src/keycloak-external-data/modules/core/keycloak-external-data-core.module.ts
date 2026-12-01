import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { LoggerModule } from '../../../core/logging/logger.module.js';
import { UserExternaldataService } from '../../../modules/authentication/domain/user-externaldata.service.js';
import { EmailResolverService } from '../../../modules/email-resolver/domain/email-resolver.service.js';
import { OrganisationExternalReadRepo } from '../../../modules/organisation/persistence/organisation-external-read.repo.js';
import { PersonExternalDataRepo } from '../../../modules/person/persistence/person-external-data.repo.js';
import { PersonenkontextExternalDataRepo } from '../../../modules/personenkontext/persistence/personenkontext-external-data.repo.js';
import { KeycloakExternalDataCoreController } from './api/keycloak-external-data-core.controller.js';

@Module({
    imports: [HttpModule, LoggerModule.register(KeycloakExternalDataCoreModule.name)],
    providers: [
        UserExternaldataService,
        PersonExternalDataRepo,
        PersonenkontextExternalDataRepo,
        OrganisationExternalReadRepo,
        EmailResolverService,
    ],
    controllers: [KeycloakExternalDataCoreController],
})
export class KeycloakExternalDataCoreModule {}
