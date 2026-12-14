import { getAiReasoningEffort } from './ai-config';

describe('AI configuration', () => {
  const original = process.env.OPENAI_REASONING_EFFORT;

  afterEach(() => {
    if (original === undefined) delete process.env.OPENAI_REASONING_EFFORT;
    else process.env.OPENAI_REASONING_EFFORT = original;
  });

  it('defaults reasoning effort to medium and accepts supported values', () => {
    delete process.env.OPENAI_REASONING_EFFORT;
    expect(getAiReasoningEffort()).toBe('medium');
    for (const value of ['low', 'medium', 'high'] as const) {
      process.env.OPENAI_REASONING_EFFORT = value;
      expect(getAiReasoningEffort()).toBe(value);
    }
  });

  it('rejects an invalid reasoning effort before an OpenAI call can be made', () => {
    process.env.OPENAI_REASONING_EFFORT = 'invalid';
    expect(() => getAiReasoningEffort()).toThrow(
      'OPENAI_REASONING_EFFORT must be one of low, medium, high',
    );
  });
});
