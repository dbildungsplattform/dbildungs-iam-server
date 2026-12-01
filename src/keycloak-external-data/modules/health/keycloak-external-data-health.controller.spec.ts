import { Test, type TestingModule } from '@nestjs/testing';
import { HealthCheckService, type HealthIndicatorFunction } from '@nestjs/terminus';
import { KeycloakExternalDataHealthController } from './keycloak-external-data-health.controller.js';
import { createMock, type DeepMocked } from '../../../../test/utils/createMock.js';
import { DatabaseHealthIndicator } from '../../../modules/health/database.health-indicator.js';
import { RedisHealthIndicator } from '../../../modules/health/redis.health-indicator.js';

describe('KeycloakExternalDataHealthController', () => {
    let controller: KeycloakExternalDataHealthController;
    let healthCheckService: DeepMocked<HealthCheckService>;
    let databaseHealthIndicator: DeepMocked<DatabaseHealthIndicator>;
    let redisHealthIndicator: DeepMocked<RedisHealthIndicator>;

    beforeAll(async () => {
        healthCheckService = createMock(HealthCheckService);
        databaseHealthIndicator = createMock(DatabaseHealthIndicator);
        redisHealthIndicator = createMock(RedisHealthIndicator);

        const module: TestingModule = await Test.createTestingModule({
            controllers: [KeycloakExternalDataHealthController],
            providers: [
                { provide: HealthCheckService, useValue: healthCheckService },
                { provide: DatabaseHealthIndicator, useValue: databaseHealthIndicator },
                { provide: RedisHealthIndicator, useValue: redisHealthIndicator },
            ],
        }).compile();

        controller = module.get<KeycloakExternalDataHealthController>(KeycloakExternalDataHealthController);
    });

    it('should be defined', () => {
        expect(controller).toBeDefined();
    });

    it('should only perform database and Redis health checks', async () => {
        await controller.check();

        expect(healthCheckService.check).toHaveBeenCalled();
        const lastCallArguments: HealthIndicatorFunction[] | undefined = healthCheckService.check.mock.lastCall?.[0];
        expect(lastCallArguments).toHaveLength(2);

        if (lastCallArguments) {
            // eslint-disable-next-line @typescript-eslint/await-thenable
            await Promise.all(lastCallArguments.map((hif: HealthIndicatorFunction) => hif.call(hif)));
        }
        expect(redisHealthIndicator.check).toHaveBeenCalled();
        expect(databaseHealthIndicator.check).toHaveBeenCalled();
    });
});
