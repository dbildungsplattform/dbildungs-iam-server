import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, ValidateIf } from 'class-validator';

export class UpdateOrganisationBodyParams {
    @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
    @IsString()
    @IsNotEmpty()
    @ApiPropertyOptional()
    public readonly name?: string;

    @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
    @IsString()
    @ApiPropertyOptional({ description: 'School email address; send an empty string to clear it.' })
    public readonly emailAdress?: string;

    @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
    @IsInt()
    @ApiPropertyOptional({ description: 'The expected version of the organisation.' })
    public readonly version?: number;
}
