import { ApiProperty } from '@nestjs/swagger';
import { PersonLockOccasion, PersonLockOccasionTypName } from '../../person/domain/person.enums.js';

export class UserLockParams {
    @ApiProperty()
    public readonly personId!: string;

    @ApiProperty()
    public readonly locked_by!: string;

    @ApiProperty({ nullable: true })
    public readonly created_at?: string;

    @ApiProperty({ nullable: true })
    public readonly locked_until?: string;

    @ApiProperty({ enum: PersonLockOccasion, enumName: PersonLockOccasionTypName })
    public readonly lock_occasion!: PersonLockOccasion;
}
