import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Article } from '../../articles/entities/article.entity';
import { Digest, DigestType } from '../entities/digest.entity';
import { DigestItem } from '../entities/digest-item.entity';
import {
  SourceEvidenceProvenance,
  SourcePromotionEvidence,
} from '../../sources/entities/source-promotion-evidence.entity';
import { SourceTaxonomyObservation } from '../../sources/entities/source-taxonomy-observation.entity';

@Injectable()
export class SourcePromotionService {
  // Scheduled Daily delivery is the only trusted promotion signal; previews and resends are excluded.
  async recordDailyDelivery(manager: EntityManager, digest: Digest): Promise<void> {
    if (digest.type !== DigestType.DAILY || !digest.userId) return;
    const items = await manager.find(DigestItem, { where: { digestId: digest.id } });
    for (const item of items) {
      const article = await manager.findOne(Article, { where: { id: item.articleId } });
      if (!article?.sourceId) continue;
      const evidenceInsert = await manager
        .createQueryBuilder()
        .insert()
        .into(SourcePromotionEvidence)
        .values({
          sourceId: article.sourceId,
          articleId: item.articleId,
          digestId: digest.id,
          provenance: SourceEvidenceProvenance.SCHEDULED_DAILY,
        })
        .orIgnore()
        .returning(['id'])
        .execute();
      // A repeated article in another scheduled Daily is not new promotion evidence.
      // Gate taxonomy observations on the same insert so one article contributes once.
      if (evidenceInsert?.raw?.length !== 1) continue;
      const ids = [
        ...new Set([
          ...(item.matchedTechnologyInterestIds ?? []),
          ...(item.matchedInterestIds ?? []),
        ]),
      ];
      for (const technologyInterestId of ids) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(SourceTaxonomyObservation)
          .values({
            sourceId: article.sourceId,
            technologyInterestId,
            firstDigestId: digest.id,
            observationCount: 1,
            provenance: SourceEvidenceProvenance.SCHEDULED_DAILY,
          })
          .onConflict(
            `("sourceId", "technologyInterestId") DO UPDATE SET "observationCount" = "source_taxonomy_observations"."observationCount" + 1, "lastObservedAt" = now()`,
          )
          .execute();
      }
      await manager.query(
        `UPDATE "sources" SET "maturity" = 'active', "status" = 'active', "enabled" = true WHERE "id" = $1 AND "maturity" = 'candidate' AND "status" = 'candidate' AND (SELECT COUNT(*) FROM "source_promotion_evidence" WHERE "sourceId" = $1) >= 3`,
        [article.sourceId],
      );
      await manager.query(
        `UPDATE "source_candidates" SET "status" = 'active' WHERE "activatedSourceId" = $1 AND "status" = 'verified' AND EXISTS (SELECT 1 FROM "sources" WHERE "id" = $1 AND "maturity" = 'active')`,
        [article.sourceId],
      );
    }
  }
}
