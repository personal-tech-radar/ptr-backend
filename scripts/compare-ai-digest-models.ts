import { readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import OpenAI from 'openai';
import { ArticleAnalysis } from '../src/ai-analysis/entities/article-analysis.entity';
import { AiDigestService } from '../src/digest/services/ai-digest.service';
import { DigestType } from '../src/digest/entities/digest.entity';
import { ProtectBatchCandidate } from '../src/digest/services/ai-digest.service';

// Deliberately read the ignored .env directly: do not allow host OPENAI_* variables to win.
const root = path.resolve(__dirname, '..');
const operationNames = [
  'daily-intro',
  'weekly-intro',
  'direction-classification',
  'protect-selection',
] as const;

type HarnessOptions = { promptDir: string; output: string };

function parseArgs(argv: string[]): HarnessOptions {
  const options: Partial<HarnessOptions> = {};
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument !== '--prompt-dir' && argument !== '--output') {
      throw new Error(`Unknown argument: ${argument}`);
    }
    const value = argv[++index];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${argument}`);
    }
    options[argument === '--prompt-dir' ? 'promptDir' : 'output'] = value;
  }
  if (!options.promptDir || !options.output) {
    throw new Error('Usage: --prompt-dir <directory> --output <file>');
  }
  return {
    promptDir: path.resolve(root, options.promptDir),
    output: path.resolve(root, options.output),
  };
}

const options = parseArgs(process.argv.slice(2));
const env = dotenv.parse(readFileSync(path.join(root, '.env')));
const apiKey = env.OPENAI_API_KEY?.trim();
if (!apiKey) throw new Error('OPENAI_API_KEY is missing from .env');

const corpus = JSON.parse(
  readFileSync(path.join(root, 'reports/2026-12-14-luna-digest-corpus.json'), 'utf8'),
) as { analysis: ArticleAnalysis; candidates: ProtectBatchCandidate[] };
const client = new OpenAI({ apiKey });
const models = ['gpt-4o-mini', 'gpt-6-luna'] as const;

type Telemetry = {
  operation: (typeof operationNames)[number];
  latencyMs: number;
  outcome: 'model' | 'error';
  usage: unknown;
  raw: string | null;
};

async function run(model: (typeof models)[number]) {
  const telemetry: Telemetry[] = [];
  let callIndex = 0;
  const service = new AiDigestService();
  service.onModuleInit();
  const prompts = (service as unknown as { prompts: Map<DigestType, string> }).prompts;
  prompts.set(
    DigestType.DAILY,
    readFileSync(path.join(options.promptDir, 'generate-daily-intro.md'), 'utf8'),
  );
  prompts.set(
    DigestType.WEEKLY,
    readFileSync(path.join(options.promptDir, 'generate-weekly-intro.md'), 'utf8'),
  );
  (service as any).model = model; // test-harness-only model override
  (service as any).openai = {
    chat: {
      completions: {
        create: async (request: any) => {
          const operation = operationNames[callIndex++];
          if (!operation) throw new Error('Unexpected extra OpenAI call');
          const startedAt = Date.now();
          try {
            const effectiveRequest = { ...request };
            if (model !== 'gpt-6-luna') delete effectiveRequest.reasoning_effort;
            const response = await client.chat.completions.create(effectiveRequest);
            telemetry.push({
              operation,
              latencyMs: Date.now() - startedAt,
              outcome: 'model',
              usage: response.usage ?? null,
              raw: response.choices[0]?.message?.content ?? null,
            });
            return response;
          } catch (error) {
            telemetry.push({
              operation,
              latencyMs: Date.now() - startedAt,
              outcome: 'error',
              usage: null,
              raw: null,
            });
            throw error;
          }
        },
      },
    },
  };
  const startedAt = Date.now();
  const daily = await service.generateIntro(DigestType.DAILY, [corpus.analysis]);
  const weekly = await service.generateIntro(DigestType.WEEKLY, [corpus.analysis]);
  let direction: unknown;
  try {
    direction = await service.classifyDirection(
      corpus.analysis,
      ['database performance'],
      ['PostgreSQL'],
    );
  } catch (error) {
    direction = {
      error:
        error instanceof Error
          ? error.message.replace(/sk-[A-Za-z0-9_-]+/g, '[REDACTED]')
          : 'classification failed',
    };
  }
  const protect = await service.selectProtectBatch(corpus.candidates, 2);
  return {
    model,
    elapsedMs: Date.now() - startedAt,
    outputs: { daily, weekly, direction, protect },
    telemetry,
  };
}

(async () => {
  const available = await client.models.list();
  const availableIds = new Set(available.data.map((item) => item.id));
  for (const model of models)
    if (!availableIds.has(model)) throw new Error(`Required model is unavailable: ${model}`);
  const result: Awaited<ReturnType<typeof run>>[] = [];
  for (const model of models) result.push(await run(model));
  writeFileSync(
    options.output,
    JSON.stringify(
      {
        corpus: '2026-12-14-luna-digest-corpus.json',
        promptDir: path.relative(root, options.promptDir),
        availableModelCount: available.data.length,
        lunaAvailable: availableIds.has('gpt-6-luna'),
        results: result,
      },
      null,
      2,
    ),
  );
  console.log(`A/B complete: ${path.relative(root, options.output)}`);
})().catch((error) => {
  console.error(error instanceof Error ? error.message : 'A/B failed');
  process.exitCode = 1;
});
