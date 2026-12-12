export function safeDisplayHeadline(
  value: unknown,
  sourceTitle: string,
  affectedTechnology?: string | null,
): string {
  const candidate = typeof value === 'string' ? value.trim() : '';
  const source = sourceTitle.trim();
  const technology = affectedTechnology?.trim() ?? '';
  const versionPattern = /\b(?:v\s*)?\d+(?:\.\d+){1,4}\b/i;
  const isBareReleaseToken = (text: string) =>
    !/[A-Za-z]{3,}/.test(text) || /^(?:v?\d+(?:\.\d+){1,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})$/.test(text);
  const hasOutcomeLanguage = (text: string) =>
    /\b(adds?|announces?|brings?|changes?|deprecates?|fix(?:es)?|improves?|introduces?|removes?|replaces?|supports?)\b/i.test(
      text,
    );
  const isHumanHeadline = (text: string) =>
    Boolean(text) &&
    !isBareReleaseToken(text) &&
    // A version followed only by changelog categories is not a reader-facing outcome.
    !(versionPattern.test(text) && !hasOutcomeLanguage(text));

  if (isHumanHeadline(candidate)) return candidate;
  if (isHumanHeadline(source)) return source;
  if (technology && !isBareReleaseToken(technology)) return `${technology} update`;
  return 'Engineering update';
}
