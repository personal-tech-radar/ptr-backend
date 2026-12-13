import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import {
  Article,
  ArticleStatus,
  ContentExtractionMethod,
} from '../articles/entities/article.entity';
import { getArticleSkipReason } from '../articles/article-date-policy';
import { ArticleAnalysis } from '../ai-analysis/entities/article-analysis.entity';
import { ContentExtractionService } from '../sources/services/content-extraction.service';
import { WebSourceConfig } from '../sources/entities/web-source-config.entity';
import { HttpService } from '../common/http/http.service';
import { QUEUE_ARTICLE_ANALYSIS, QueueService } from '../queue/services/queue.service';
import {
  getRepairStatus,
  isTrustedRepairPublicationDate,
  isUsableRepairPublicationDate,
  parseRepairOptions,
  shouldSkipUndatedPendingAnalysis,
} from './repair-article-options';
const RECENT_HOURS = 78;
const CONTAMINATED_METHODS = new Set(['opengraph', 'json_ld']);
// The local Node.js Blog import stamped every one of these rows with the same ingestion-time
// value. This is a known cohort, not a heuristic about whether an article is old.
const KNOWN_FALSE_NODE_BLOG_DATE = '2026-12-07T01:57:30.822Z';
type ArticleSnapshot = {
  articleId: string;
  publishedAt: string | null;
  status: ArticleStatus;
  bodyLength: number;
  analysisFullAt: string | null;
  analysisInvalidatedAt: string | null;
};

type Report = {
  mode: string;
  generatedAt: string;
  backupPath?: string;
  before: Record<string, unknown>;
  candidates: Array<{ articleId: string; source: string; url: string; reason: string }>;
  repaired: string[];
  changes: Array<{
    articleId: string;
    source: string;
    oldPublishedAt: string | null;
    newPublishedAt: string | null;
    oldBodyLength: number;
    newBodyLength: number;
    oldStatus: ArticleStatus;
    newStatus: ArticleStatus;
    reason: string;
  }>;
  unresolved: string[];
  skipped: string[];
  queued: string[];
  errors: Array<{ articleId: string; url: string; error: string }>;
  beforeArticleSnapshots: ArticleSnapshot[];
  afterArticleSnapshots?: ArticleSnapshot[];
  analysisQueueBefore: Array<{ articleId: string; state: string | null }>;
  analysisQueueAfter?: Array<{ articleId: string; state: string | null }>;
  after?: Record<string, unknown>;
};

function plainLength(value: string | null): number {
  return value ? value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length : 0;
}

function parseDate(value?: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function main(): Promise<void> {
  const options = parseRepairOptions(process.argv.slice(2));
  const { apply, datesOnly: dateOnly, backupPath } = options;
  if (!options.source && !options.article) {
    throw new Error('Refusing an unscoped repair; provide exactly --source <id-or-name> or --article <id>');
  }
  if (options.source && options.article) {
    throw new Error('Use only one repair scope: --source or --article');
  }
  // Keep the maintenance context from starting cron or consuming digest/mail work.
  process.env.PTR_ARTICLE_REPAIR_MODE = '1';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });

  try {
    const dataSource = app.get(DataSource);
    const articleRepo = dataSource.getRepository(Article);
    const analysisRepo = dataSource.getRepository(ArticleAnalysis);
    const webSourceConfigRepo = dataSource.getRepository(WebSourceConfig);
    const extraction = app.get(ContentExtractionService);
    const http = app.get(HttpService);
    const queue = app.get(QueueService);
    const articles = await articleRepo.find({ relations: { source: true }, withDeleted: false });
    const webSourceConfigs = await webSourceConfigRepo.find();
    const selectorBySourceId = new Map(
      webSourceConfigs
        .filter((config) => Boolean(config.articleContentSelector))
        .map((config) => [config.sourceId, config.articleContentSelector] as const),
    );
    const now = Date.now();
    const staleNew = (article: Article) =>
      article.status === ArticleStatus.NEW &&
      (!article.publishedAt || now - article.publishedAt.getTime() > RECENT_HOURS * 3600000);
    const knownFalseDateCohort = (article: Article) =>
      article.source?.name === 'Node.js Blog' &&
      article.publishedAt?.toISOString() === KNOWN_FALSE_NODE_BLOG_DATE;
    const hasRepairMarker = (article: Article) =>
      article.source?.name !== 'Node.js Foundation Medium Publication' &&
      typeof article.contentExtractionConfig?.repairedAt === 'string';
    const structuredContaminated = (article: Article) =>
      article.source?.name !== 'Node.js Foundation Medium Publication' &&
      CONTAMINATED_METHODS.has(String(article.contentExtractionConfig?.method ?? ''));
    const contaminated = (article: Article) =>
      structuredContaminated(article) ||
      knownFalseDateCohort(article);
    const scopedArticles = articles.filter((article) => {
      if (options.article) return article.id === options.article;
      return article.sourceId === options.source || article.source?.name === options.source;
    });
    // A null date is itself unresolved evidence. Keep it in later repair audits even
    // after a body repair changes the extraction method and clears contamination.
    const candidates = scopedArticles.filter((article) =>
      contaminated(article) || staleNew(article) || !article.publishedAt ||
      (article.status === ArticleStatus.SKIPPED && article.skipReason !== null),
    );
    const bySource = new Map<string, number>();
    for (const article of articles.filter(contaminated)) {
      const name = article.source?.name ?? 'unknown';
      bySource.set(name, (bySource.get(name) ?? 0) + 1);
    }
    const openAiSnippetCount = articles.filter(
      (article) =>
        article.source?.name === 'OpenAI Blog' &&
        plainLength(article.rawContent) < 400,
    ).length;
    const nodeFalseDateCount = articles.filter(
      (article) => knownFalseDateCohort(article),
    ).length;

    const report: Report = {
      mode: apply ? 'apply' : 'audit',
      generatedAt: new Date().toISOString(),
      backupPath,
      before: {
        totalArticles: articles.length,
        staleNew: articles.filter(staleNew).length,
        contaminated: candidates.filter(contaminated).length,
        contaminatedBySource: Object.fromEntries(bySource),
        nodeFalseDateCount,
        openAiSnippetCount,
        expectedNodeFalseDatesConfirmed: nodeFalseDateCount === 20,
        expectedOpenAiSnippetsConfirmed: openAiSnippetCount === 17,
        scope: options.article ? { article: options.article } : { source: options.source },
        scopedArticles: scopedArticles.length,
        repairedMarkerCount: articles.filter(hasRepairMarker).length,
        repairedOpenAiCount: articles.filter(
          (article) => hasRepairMarker(article) && article.source?.name === 'OpenAI Blog',
        ).length,
        repairedPostgresOfficialCount: articles.filter(
          (article) => hasRepairMarker(article) && article.source?.name === 'PostgreSQL Official News',
        ).length,
      },
      candidates: candidates.map((article) => ({
        articleId: article.id,
        source: article.source?.name ?? 'unknown',
        url: article.url,
        reason: contaminated(article) ? 'contaminated-or-repaired' : 'stale-new',
      })),
      repaired: [],
      changes: [],
      unresolved: [],
      skipped: [],
      queued: [],
      errors: [],
      beforeArticleSnapshots: [],
      analysisQueueBefore: [],
    };

    const analysisByArticle = new Map(
      (await analysisRepo.find({ where: candidates.map((article) => ({ articleId: article.id })) }))
        .map((analysis) => [analysis.articleId, analysis] as const),
    );
    report.beforeArticleSnapshots = candidates.map((article) => {
      const analysis = analysisByArticle.get(article.id);
      return {
        articleId: article.id,
        publishedAt: article.publishedAt?.toISOString() ?? null,
        status: article.status,
        bodyLength: plainLength(article.rawContent),
        analysisFullAt: analysis?.fullAnalysisAt?.toISOString() ?? null,
        analysisInvalidatedAt: analysis?.invalidatedAt?.toISOString() ?? null,
      };
    });
    report.analysisQueueBefore = await Promise.all(
      candidates.map(async (article) => ({
        articleId: article.id,
        state: (await queue.getJob('article-analysis', `article-${article.id}`))?.state ?? null,
      })),
    );

    const recordChange = (
      article: Article,
      update: Partial<Article>,
      reason: string,
    ): void => {
      if (!Object.keys(update).length) return;
      report.changes.push({
        articleId: article.id,
        source: article.source?.name ?? 'unknown',
        oldPublishedAt: article.publishedAt?.toISOString() ?? null,
        newPublishedAt: (Object.prototype.hasOwnProperty.call(update, 'publishedAt')
          ? update.publishedAt
          : article.publishedAt)?.toISOString() ?? null,
        oldBodyLength: plainLength(article.rawContent),
        newBodyLength: plainLength(update.rawContent ?? article.rawContent),
        oldStatus: article.status,
        newStatus: update.status ?? article.status,
        reason,
      });
    };

    if (apply) {
      const backupIsReadableFile = (() => {
        if (!backupPath) return false;
        try {
          const stats = fs.statSync(backupPath);
          fs.accessSync(backupPath, fs.constants.R_OK);
          return stats.isFile() && stats.size > 0;
        } catch {
          return false;
        }
      })();
      if (!backupIsReadableFile) {
        throw new Error('Refusing --apply without a readable PTR_REPAIR_BACKUP_PATH');
      }
      for (const article of candidates) {
        try {
          const response = await http.request<string>({
            method: 'GET',
            url: article.url,
            responseType: 'text',
          });
          const result = extraction.extract(
            response.data,
            article.url,
            selectorBySourceId.get(article.sourceId),
          );
          const trustedPublishedAt = isTrustedRepairPublicationDate(
            result.publicationDateSource,
            result.publicationDateTrusted === true,
          )
            ? result.publishedAt
            : null;
          let date = parseDate(trustedPublishedAt);
          if (date && !isUsableRepairPublicationDate(date, new Date(now))) {
            report.unresolved.push(`${article.id}:future-trusted-publication-date`);
            date = null;
          }
          const substantive = result.success && plainLength(result.textContent) >= 240;
          const update: Partial<Article> = {};

          const extractedContent = result.content ?? result.textContent;
          const contentChanged = substantive && extractedContent !== article.rawContent;
          if (contentChanged && !dateOnly) {
            update.rawContent = extractedContent;
            update.summaryFromFeed = result.textContent?.slice(0, 500) ?? article.summaryFromFeed;
            update.contentExtractionMethod = result.method === 'readability'
              ? ContentExtractionMethod.READABILITY
              : ContentExtractionMethod.CHEERIO_SELECTOR;
            update.contentExtractionConfig = {
              ...(article.contentExtractionConfig ?? {}),
              method: result.method,
              repairedAt: new Date().toISOString(),
            };
            report.repaired.push(article.id);
          }

          if ((contaminated(article) || !article.publishedAt || staleNew(article)) && date && date.getTime() !== article.publishedAt?.getTime()) {
            update.publishedAt = date;
          }
          if (!date && !article.publishedAt) report.unresolved.push(article.id);

          const nextDate = update.publishedAt === undefined ? article.publishedAt : update.publishedAt;
          const analysis = analysisByArticle.get(article.id) ??
            (await analysisRepo.findOne({ where: { articleId: article.id } }));
          const repairRequiresAnalysis = !dateOnly && (
            Object.prototype.hasOwnProperty.call(update, 'rawContent') ||
            Object.prototype.hasOwnProperty.call(update, 'publishedAt'));
          const analysisMustBeRebuilt = Boolean(analysis && repairRequiresAnalysis);
          const repairStatus = shouldSkipUndatedPendingAnalysis(article.status, nextDate)
            ? ArticleStatus.SKIPPED
            : getRepairStatus({
              currentStatus: article.status,
              nextPublishedAt: nextDate,
              now: new Date(now),
              substantive,
              requiresAnalysis: repairRequiresAnalysis,
            });
          // Only a trusted, recent publication date can be requeued. Old or undated analyzed
          // rows may still receive canonical metadata, but their existing analysis/status remain
          // untouched because no safe replacement analysis can be scheduled for them.
          const requeueable = repairStatus === ArticleStatus.PENDING_ANALYSIS && substantive;
          const needsAnalysisQueue = repairRequiresAnalysis && requeueable;
          let preparedJobId: string | undefined;
          if (needsAnalysisQueue) {
            if (!process.env.OPENAI_API_KEY?.trim() || process.env.OPENAI_API_KEY.includes('placeholder')) {
              report.unresolved.push(`${article.id}:analysis-withheld-no-provider-key`);
              continue;
            }
            const prepared = await queue.prepareAnalyzeArticleRetry(article.id);
            preparedJobId = prepared.jobId;
          }
          if (analysisMustBeRebuilt && requeueable && preparedJobId) {
            await analysisRepo.update({ articleId: article.id }, {
              invalidatedAt: new Date(),
            });
          }
          if (repairStatus === ArticleStatus.SKIPPED) {
            update.skipReason = getArticleSkipReason(nextDate, new Date(now));
            if (article.status === ArticleStatus.NEW || article.status === ArticleStatus.PENDING_ANALYSIS || article.status === ArticleStatus.SKIPPED) {
              if (article.status === ArticleStatus.PENDING_ANALYSIS) {
                // Cancel only safely cancellable queued work. An active worker will re-check
                // the same date gate and converge to skipped without invalidating old analysis.
                await queue.cancelPendingJob(QUEUE_ARTICLE_ANALYSIS, `article-${article.id}`);
              }
              update.status = repairStatus;
              report.skipped.push(article.id);
            }
          } else if (requeueable &&
            (!analysis?.fullAnalysisAt || analysisMustBeRebuilt)) {
            update.skipReason = null;
            update.status = repairStatus;
            recordChange(article, update, dateOnly ? 'date-provenance-recheck' : 'canonical-page-repair');
            try {
              await articleRepo.update(article.id, update as any);
              if (preparedJobId) await queue.activatePreparedArticleAnalysisRetry(preparedJobId);
              report.queued.push(article.id);
            } catch (error) {
              if (preparedJobId) await queue.compensatePreparedArticleAnalysisRetry(preparedJobId);
              throw error;
            }
            continue;
          }
          const reason = dateOnly
            ? 'date-provenance-recheck'
            : substantive
              ? 'canonical-page-repair'
              : 'unresolved-canonical-page';
          recordChange(article, update, reason);
          if (Object.keys(update).length) {
            try {
              await articleRepo.update(article.id, update as any);
              if (preparedJobId) await queue.activatePreparedArticleAnalysisRetry(preparedJobId);
              if (preparedJobId) report.queued.push(article.id);
            } catch (error) {
              if (preparedJobId) await queue.compensatePreparedArticleAnalysisRetry(preparedJobId);
              throw error;
            }
          }
        } catch (err) {
          report.errors.push({ articleId: article.id, url: article.url, error: (err as Error).message });
          // A failed canonical fetch is not evidence that the stored date is wrong. Never
          // destroy publication metadata or change status on a transport/extraction failure.
          report.unresolved.push(`${article.id}:canonical-fetch-or-extraction-error`);
        }
      }
      const after = await articleRepo.find({ relations: { source: true } });
      const afterById = new Map(after.map((article) => [article.id, article] as const));
      const afterAnalyses = new Map(
        (await analysisRepo.find({ where: candidates.map((article) => ({ articleId: article.id })) }))
          .map((analysis) => [analysis.articleId, analysis] as const),
      );
      report.afterArticleSnapshots = candidates.map((candidate) => {
        const article = afterById.get(candidate.id);
        const analysis = afterAnalyses.get(candidate.id);
        return {
          articleId: candidate.id,
          publishedAt: article?.publishedAt?.toISOString() ?? null,
          status: article?.status ?? ArticleStatus.FAILED,
          bodyLength: plainLength(article?.rawContent ?? null),
          analysisFullAt: analysis?.fullAnalysisAt?.toISOString() ?? null,
          analysisInvalidatedAt: analysis?.invalidatedAt?.toISOString() ?? null,
        };
      });
      report.analysisQueueAfter = await Promise.all(
        candidates.map(async (article) => ({
          articleId: article.id,
          state: (await queue.getJob('article-analysis', `article-${article.id}`))?.state ?? null,
        })),
      );
      report.after = {
        totalArticles: after.length,
        newOldOrNull: after.filter(staleNew).length,
        preservedAnalyses: await analysisRepo.count(),
      };
    }

    const reportPath = path.resolve('reports', `article-repair-${apply ? 'apply' : 'audit'}-${Date.now()}.json`);
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ ...report, reportPath }, null, 2));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Article repair failed: ${(error as Error).message}`);
    process.exit(1);
  });
}
