import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { HeaderAPIKeyStrategy } from 'passport-headerapikey';
import { HeaderApiKeyConfig } from '../../shared/config/index.js';

@Injectable()
export class InternalCommunicationApiKeyStrategy extends PassportStrategy(HeaderAPIKeyStrategy, 'api-key') {
    public constructor(private readonly headerApiKeyConfig: HeaderApiKeyConfig) {
        super({ header: 'api-key', prefix: '' }, false);
    }

    public validate(apiKey: string, done: (error: Error | null, valid: boolean | null) => void): void {
        if (
            !this.headerApiKeyConfig.INTERNAL_COMMUNICATION_API_KEY ||
            apiKey !== this.headerApiKeyConfig.INTERNAL_COMMUNICATION_API_KEY
        ) {
            return done(new UnauthorizedException('Invalid API key'), null);
        }
        return done(null, true);
    }
}
