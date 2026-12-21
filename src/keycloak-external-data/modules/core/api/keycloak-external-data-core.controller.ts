import { Body, Controller, HttpCode, Post, UseGuards, UseInterceptors, Version } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiHeader, ApiOperation, ApiOkResponse } from '@nestjs/swagger';
import { UserExternalDataV2BodyParams } from '../../../../modules/authentication/api/externaldata/user-externaldata-v2.body.params.js';
import { UserExternalDataV2Response } from '../../../../modules/authentication/api/externaldata/user-externaldata-v2.response.js';
import {
    UserExternaldataService,
    UserExternalData,
} from '../../../../modules/authentication/domain/user-externaldata.service.js';
import { ExternalDataCacheInterceptor } from '../../../../shared/cache/external-data-cache-interceptor.js';
import { DomainError } from '../../../../shared/error/domain.error.js';

@ApiHeader({ name: 'api-key', description: 'Internal API key for server-to-server communication', required: true })
@Controller()
export class KeycloakExternalDataCoreController {
    public constructor(private readonly userExternaldataService: UserExternaldataService) {}

    @UseInterceptors(ExternalDataCacheInterceptor)
    @Version('2')
    @Post('externaldata')
    @HttpCode(200)
    @UseGuards(AuthGuard('api-key'))
    @ApiOperation({ summary: 'External Data about the requested user, scoped to a single Angebot.' })
    @ApiOkResponse({
        description: 'Returns external Data about the requested user for the given Angebot.',
        type: UserExternalDataV2Response,
    })
    public async getExternalDataV2(@Body() params: UserExternalDataV2BodyParams): Promise<UserExternalDataV2Response> {
        const result: Result<UserExternalData, DomainError> = await this.userExternaldataService.getExternalData(
            params.sub,
            params.keycloakClientId,
            params.includeEmailAddress ?? false,
        );
        if (!result.ok) {
            throw result.error;
        }

        return UserExternalDataV2Response.createNew(result.value);
    }
}
