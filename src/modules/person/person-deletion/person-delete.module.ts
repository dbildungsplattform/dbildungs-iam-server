import { Module } from '@nestjs/common';
import { PersonModule } from '../person.module.js';
import { PersonDeleteService } from './person-delete.service.js';
import { PersonenKontextModule } from '../../personenkontext/personenkontext.module.js';
import { LoggerModule } from '../../../core/logging/logger.module.js';
import { RolleModule } from '../../rolle/rolle.module.js';

@Module({
    imports: [PersonModule, PersonenKontextModule, RolleModule, LoggerModule.register(PersonDeleteModule.name)],
    providers: [PersonDeleteService],
    exports: [PersonDeleteService],
})
export class PersonDeleteModule {}
