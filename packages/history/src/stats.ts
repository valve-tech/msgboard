import type { Queryable } from './archive.js'

/** The chains the box indexer archives. Stats answer for these only. */
export const STATS_CHAINS = [1, 369, 943, 11155111] as const

export const STATS_MAX_DAYS = 90
const DAY_MS = 86_400_000

export type StatsDeps = {
  /** The Postgres pool that reads the shared `message_archive` table. */
  pool: Queryable
  /** How long an answer is cached in memory. Defaults to 5 minutes. */
  cacheMs?: number
  /** Clock seam for tests. */
  now?: () => number
}

export type ChainStats = {
  chainId: number
  total: number
  last24h: number
  /** ISO time of the oldest archived message, or null when the chain has none. */
  firstSeen: string | null
  /** Messages per UTC day, oldest first. The last entry is today, so far. */
  days: { day: string; count: number }[]
}

export type StatsResult = { status: number; body: unknown }

/** Matches `/stats/:chainId`, or null. */
export const matchStatsRoute = (pathname: string): { chainId: string } | null => {
  const parts = pathname.split('/').filter((s) => s.length > 0)
  return parts.length === 2 && parts[0] === 'stats' ? { chainId: parts[1] } : null
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const load = async (pool: Queryable, chainId: number, days: number, nowMs: number): Promise<ChainStats> => {
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS
  const from = todayStart - (days - 1) * DAY_MS
  const [totals, daily] = await Promise.all([
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE first_seen_at >= $2)::int AS last24h,
              min(first_seen_at) AS first_seen
         FROM message_archive WHERE chain_id = $1`,
      [chainId, new Date(nowMs - DAY_MS).toISOString()],
    ),
    pool.query(
      `SELECT to_char(date_trunc('day', first_seen_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, count(*)::int AS count
         FROM message_archive WHERE chain_id = $1 AND first_seen_at >= $2
        GROUP BY 1`,
      [chainId, new Date(from).toISOString()],
    ),
  ])
  const t = totals.rows[0] as { total: number; last24h: number; first_seen: Date | string | null } | undefined
  const byDay = new Map((daily.rows as { day: string; count: number }[]).map((r) => [r.day, Number(r.count)]))
  return {
    chainId,
    total: Number(t?.total ?? 0),
    last24h: Number(t?.last24h ?? 0),
    firstSeen: t?.first_seen ? new Date(t.first_seen).toISOString() : null,
    days: Array.from({ length: days }, (_, i) => {
      const day = isoDay(from + i * DAY_MS)
      return { day, count: byDay.get(day) ?? 0 }
    }),
  }
}

/**
 * Builds the `/stats/:chainId?days=N` handler. A count over 1.5M rows takes ~200 ms, so each
 * answer is cached in memory; concurrent callers share one in-flight query.
 */
export const createStatsHandler = (deps: StatsDeps) => {
  const cacheMs = deps.cacheMs ?? 5 * 60_000
  const now = deps.now ?? Date.now
  const cache = new Map<string, { at: number; value: Promise<ChainStats> }>()

  return async (route: { chainId: string }, params: URLSearchParams): Promise<StatsResult> => {
    const chainId = Number(route.chainId)
    if (!/^\d+$/.test(route.chainId) || !(STATS_CHAINS as readonly number[]).includes(chainId)) {
      return { status: 400, body: { ok: false, error: `chainId must be one of ${STATS_CHAINS.join(', ')}` } }
    }
    const rawDays = params.get('days') ?? '30'
    const days = Number(rawDays)
    if (!/^\d+$/.test(rawDays) || days < 1 || days > STATS_MAX_DAYS) {
      return { status: 400, body: { ok: false, error: `days must be an integer from 1 to ${STATS_MAX_DAYS}` } }
    }

    const key = `${chainId}:${days}`
    const t = now()
    let hit = cache.get(key)
    if (!hit || t - hit.at > cacheMs) {
      const entry = { at: t, value: load(deps.pool, chainId, days, t) }
      cache.set(key, entry)
      // Never cache a failure: the next request retries.
      entry.value.catch(() => cache.get(key) === entry && cache.delete(key))
      hit = entry
    }
    return { status: 200, body: await hit.value }
  }
}
