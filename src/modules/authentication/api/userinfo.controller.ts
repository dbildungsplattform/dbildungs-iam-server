import { Cache, CACHE_MANAGER } from '@nestjs/cache-manager';
import { Controller, Get, Inject, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
    ApiBearerAuth,
    ApiNotFoundResponse,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { Request } from 'express';
import { DomainError } from '../../../shared/error/index.js';
import { AuthenticatedUser } from '../passport/jwt.strategy.js';
import { UserExternalData, UserExternaldataService } from '../domain/user-externaldata.service.js';
import { UserExternalDataUserinfoResponse } from './externaldata/user-externaldata-userinfo.response.js';
import { Public } from './public.decorator.js';

@ApiTags('Userinfo')
@ApiBearerAuth()
@Controller({ path: 'userinfo' })
export class UserinfoController {
    public constructor(
        private readonly userExternaldataService: UserExternaldataService,
        @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    ) {}

    @Get()
    @Public()
    @UseGuards(AuthGuard('jwt'))
    @ApiOperation({
        summary: 'OIDC userinfo of the token holder, scoped to the Angebot (azp) of the access token.',
        description:
            'Returns the external data of the user, including schools of permitted Behoerden. Requires a valid Bearer access token. The result is cached per access token for the default cache TTL.',
    })
    @ApiOkResponse({ type: UserExternalDataUserinfoResponse })
    @ApiUnauthorizedResponse({ description: 'Token is invalid or lacks the sub or azp claim.' })
    @ApiNotFoundResponse({ description: 'The user has no permission for the Angebot (azp) of the token.' })
    public async getUserinfo(@Req() request: Request): Promise<UserExternalDataUserinfoResponse> {
        const user: AuthenticatedUser | undefined = request.user as AuthenticatedUser | undefined;
        if (!user?.sub || !user.azp) {
            throw new UnauthorizedException('Access token must contain sub and azp claims');
        }

        // Keyed by token hash so that no raw access token ends up in the cache store.
        const cacheKey: string = `userinfo:${createHash('sha256').update(user.access_token).digest('hex')}`;
        const cached: UserExternalData | undefined = await this.cacheManager.get<UserExternalData>(cacheKey);
        if (cached) {
            return UserExternalDataUserinfoResponse.createWithSub(user.sub, cached);
        }

        const result: Result<UserExternalData, DomainError> = await this.userExternaldataService.getExternalData(
            user.sub,
            user.azp,
            true,
            true,
        );
        if (!result.ok) {
            throw result.error;
        }

        await this.cacheManager.set(cacheKey, result.value);

        return UserExternalDataUserinfoResponse.createWithSub(user.sub, result.value);
    }
}
