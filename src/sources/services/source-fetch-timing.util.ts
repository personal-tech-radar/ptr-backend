export function getLatestSourceFetchAt(
  lastAttemptAt: Date | null | undefined,
  lastSuccessfulFetchAt: Date | null | undefined,
): Date | null {
  const timestamps = [lastAttemptAt, lastSuccessfulFetchAt].filter(
    (value): value is Date => value instanceof Date,
  );
  if (timestamps.length === 0) return null;
  return new Date(Math.max(...timestamps.map((value) => value.getTime())));
}
