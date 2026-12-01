import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { DatabaseHealthIndicator } from '../../../modules/health/database.health-indicator.js';
import { RedisHealthIndicator } from '../../../modules/health/redis.health-indicator.js';
import { KeycloakExternalDataHealthController } from './keycloak-external-data-health.controller.js';

@Module({
    imports: [TerminusModule],
    providers: [RedisHealthIndicator, DatabaseHealthIndicator],
    controllers: [KeycloakExternalDataHealthController],
})
export class KeycloakExternalDataHealthModule {}
