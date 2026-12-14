import { ChatCompletion } from 'openai/resources/chat/completions';

/** Validate the small response boundary shared by all structured OpenAI calls. */
export function completionText(response: ChatCompletion, context: string): string {
  const choice = response.choices[0];
  if (!choice || choice.finish_reason !== 'stop') {
    throw new Error(`${context} completion ended with ${choice?.finish_reason ?? 'no choice'}`);
  }

  const text = choice.message.content?.trim() ?? '';
  if (!text) throw new Error(`${context} completion was empty`);
  return text;
}

export function completionJson<T>(response: ChatCompletion, context: string): T {
  const text = completionText(response, context);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${context} completion was not valid JSON`);
  }
}
