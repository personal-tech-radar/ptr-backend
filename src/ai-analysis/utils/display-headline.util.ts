export function safeDisplayHeadline(value: unknown, sourceTitle: string): string {
  const candidate = typeof value === 'string' ? value.trim() : '';
  const source = sourceTitle.trim();
  const isBareReleaseToken = (text: string) =>
    !/[A-Za-z]{3,}/.test(text) || /^(?:v?\d+(?:\.\d+){1,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})$/.test(text);
  return candidate && !isBareReleaseToken(candidate)
    ? candidate
    : !isBareReleaseToken(source)
      ? source
      : 'Engineering update';
}
