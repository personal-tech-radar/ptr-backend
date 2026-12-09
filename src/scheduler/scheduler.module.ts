import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { QueueModule } from '../queue/queue.module';
import { SchedulerService } from './services/scheduler.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SourceCoverage } from '../sources/entities/source-coverage.entity';
import { Source } from '../sources/entities/source.entity';
import { IngestionScheduleService } from './services/ingestion-schedule.service';
import { TaxonomyModule } from '../taxonomy/taxonomy.module';

// Schedule ingestion and digest work without legacy stream-specific cadence rules.
@Module({
  imports: [
    ScheduleModule.forRoot(),
    QueueModule,
    TypeOrmModule.forFeature([SourceCoverage, Source]),
    TaxonomyModule,
  ],
  providers: [SchedulerService, IngestionScheduleService],
})
export class SchedulerModule {}
