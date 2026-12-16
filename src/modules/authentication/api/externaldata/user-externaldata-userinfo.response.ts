import { ApiProperty } from '@nestjs/swagger';
import { UserExternalData } from '../../domain/user-externaldata.service.js';
import { UserExternalDataV2Response } from './user-externaldata-v2.response.js';

export class UserExternalDataUserinfoResponse extends UserExternalDataV2Response {
    @ApiProperty()
    public sub: string;

    private constructor(sub: string, userExternalData: UserExternalData) {
        super(userExternalData);
        this.sub = sub;
    }

    public static createWithSub(sub: string, userExternalData: UserExternalData): UserExternalDataUserinfoResponse {
        return new UserExternalDataUserinfoResponse(sub, userExternalData);
    }
}
