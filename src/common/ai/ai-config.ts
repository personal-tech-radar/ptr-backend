export const DEFAULT_AI_MODEL = 'gpt-6-luna';
export const DEFAULT_AI_REASONING_EFFORT: AiReasoningEffort = 'medium';

export type AiReasoningEffort = 'low' | 'medium' | 'high';

/** Resolve the single production model setting; comparison harnesses may override the service seam. */
export function getAiModel(): string {
  return process.env.OPENAI_MODEL || DEFAULT_AI_MODEL;
}

/** Resolve and validate the reasoning effort used by every structured OpenAI call. */
export function getAiReasoningEffort(): AiReasoningEffort {
  const value = process.env.OPENAI_REASONING_EFFORT?.trim() || DEFAULT_AI_REASONING_EFFORT;
  if (value !== 'low' && value !== 'medium' && value !== 'high') {
    throw new Error(
      `OPENAI_REASONING_EFFORT must be one of low, medium, high; received "${value}"`,
    );
  }
  return value;
}
