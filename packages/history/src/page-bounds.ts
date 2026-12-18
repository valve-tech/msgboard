/** The most rows one archive query returns, whichever implementation serves it. */
export const MAX_ROWS = 1000

/** Coerces a caller's limit and offset to bounded integers: 100 rows by default, {@link MAX_ROWS} at most. */
export const pageBounds = (filter: { limit?: number; offset?: number }): { limit: number; offset: number } => ({
  limit: Math.min(Math.max(Number.parseInt(String(filter.limit ?? 100), 10) || 100, 1), MAX_ROWS),
  offset: Math.max(Number.parseInt(String(filter.offset ?? 0), 10) || 0, 0),
})
