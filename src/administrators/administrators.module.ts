import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { getJwtSecret } from '../auth/utils/jwt-secret.util';
import { AdministratorAuthController } from './controllers/administrator-auth.controller';
import { AdministratorsController } from './controllers/administrators.controller';
import { Administrator } from './entities/administrator.entity';
import { AdministratorRevokedToken } from './entities/administrator-revoked-token.entity';
import { AdministratorAuthGuard } from './guards/administrator-auth.guard';
import { AdministratorBootstrapService } from './services/administrator-bootstrap.service';
import { AdministratorService } from './services/administrator.service';
import { AdministratorJwtStrategy } from './strategies/administrator-jwt.strategy';
import { AdminDashboardController } from './controllers/admin-dashboard.controller';
import { AdminDashboardService } from './services/admin-dashboard.service';
import { User } from '../users/entities/user.entity';
import { Source } from '../sources/entities/source.entity';
import { Article } from '../articles/entities/article.entity';
import { Digest } from '../digest/entities/digest.entity';
import { DigestItem } from '../digest/entities/digest-item.entity';
import { SourceCandidate } from '../sources/entities/source-candidate.entity';
import { QueueModule } from '../queue/queue.module';

// Wire administrator authentication and read-only operational dashboard endpoints.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Administrator,
      AdministratorRevokedToken,
      User,
      Source,
      Article,
      Digest,
      DigestItem,
      SourceCandidate,
    ]),
    QueueModule,
    PassportModule,
    JwtModule.registerAsync({ useFactory: () => ({ secret: getJwtSecret() }) }),
  ],
  controllers: [AdministratorAuthController, AdministratorsController, AdminDashboardController],
  providers: [
    AdministratorService,
    AdministratorBootstrapService,
    AdministratorJwtStrategy,
    AdministratorAuthGuard,
    AdminDashboardService,
  ],
  exports: [AdministratorService, AdministratorAuthGuard],
})
export class AdministratorsModule {}
