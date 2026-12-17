import { Module } from '@nestjs/common';
import { ItController } from './it.controller';
import { ItService } from './it.service';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [ItController],
  providers: [ItService],
})
export class ItModule {}
