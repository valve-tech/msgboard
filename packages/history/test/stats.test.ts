import { afterEach, describe, expect, it } from 'vitest'
import { archiveServer, type ArchiveServer } from '../src/server.js'
import type { Archive } from '../src/archive.js'
import { createStatsHandler, matchStatsRoute } from '../src/stats.js'

const NOW = Date.parse('2026-12-07T15:00:00Z')

/** A fake pool: answers the totals query and the daily group-by, and counts calls. */
const fakePool = (fail = false) => {
  const pool = {
    calls: 0,
    params: [] as unknown[][],
    query: async (text: string, params: unknown[] = []) => {
      pool.calls++
      pool.params.push(params)
      if (fail) throw new Error('connect ECONNREFUSED postgres://user:secret@db/x')
      if (text.includes('GROUP BY'))
        return {
          rows: [
            { day: '2026-12-05', count: 4 },
            { day: '2026-12-07', count: 2 },
          ],
        }
      return { rows: [{ total: 1000, last24h: 7, first_seen: new Date('2026-06-06T01:02:03Z') }] }
    },
  }
  return pool
}

describe('matchStatsRoute', () => {
  it('matches /stats/:chainId only', () => {
    expect(matchStatsRoute('/stats/943')).toEqual({ chainId: '943' })
    expect(matchStatsRoute('/stats')).toBeNull()
    expect(matchStatsRoute('/stats/943/x')).toBeNull()
    expect(matchStatsRoute('/messages')).toBeNull()
  })
})

describe('stats handler', () => {
  it('returns totals and a zero-filled UTC day series, oldest first', async () => {
    const handler = createStatsHandler({ pool: fakePool(), now: () => NOW })
    const res = await handler({ chainId: '943' }, new URLSearchParams('days=3'))
    expect(res).toEqual({
      status: 200,
      body: {
        chainId: 943,
        total: 1000,
        last24h: 7,
        firstSeen: '2026-06-06T01:02:03.000Z',
        days: [
          { day: '2026-12-05', count: 4 },
          { day: '2026-12-06', count: 0 },
          { day: '2026-12-07', count: 2 },
        ],
      },
    })
  })

  it('defaults to 30 days and starts the series at a UTC midnight', async () => {
    const pool = fakePool()
    const handler = createStatsHandler({ pool, now: () => NOW })
    const res = await handler({ chainId: '369' }, new URLSearchParams())
    expect((res.body as { days: unknown[] }).days).toHaveLength(30)
    expect(pool.params[1]).toEqual([369, '2026-11-08T00:00:00.000Z'])
  })

  it.each([['5'], ['abc'], ['943.0'], ['-1'], ['0x3af']])('rejects chainId %s', async (chainId) => {
    const handler = createStatsHandler({ pool: fakePool(), now: () => NOW })
    expect((await handler({ chainId }, new URLSearchParams())).status).toBe(400)
  })

  it.each([['0'], ['91'], ['1.5'], ['x'], ['']])('rejects days=%s', async (days) => {
    const handler = createStatsHandler({ pool: fakePool(), now: () => NOW })
    expect((await handler({ chainId: '1' }, new URLSearchParams({ days }))).status).toBe(400)
  })

  it('caches an answer, then refreshes it after cacheMs', async () => {
    const pool = fakePool()
    let t = NOW
    const handler = createStatsHandler({ pool, now: () => t, cacheMs: 1000 })
    await handler({ chainId: '943' }, new URLSearchParams())
    await handler({ chainId: '943' }, new URLSearchParams())
    expect(pool.calls).toBe(2) // one totals + one daily query
    t += 1001
    await handler({ chainId: '943' }, new URLSearchParams())
    expect(pool.calls).toBe(4)
  })

  it('does not cache a failure', async () => {
    const pool = fakePool(true)
    const handler = createStatsHandler({ pool, now: () => NOW })
    await expect(handler({ chainId: '943' }, new URLSearchParams())).rejects.toThrow()
    await expect(handler({ chainId: '943' }, new URLSearchParams())).rejects.toThrow()
    expect(pool.calls).toBe(4)
  })
})

describe('archiveServer stats group', () => {
  const archive = { migrate: async () => {}, record: async () => {}, prune: async () => {}, query: async () => [] } as Archive
  let server: ArchiveServer | undefined
  afterEach(async () => {
    await server?.close()
    server = undefined
  })

  const get = async (url: string, headers: Record<string, string> = {}): Promise<Response> => {
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        return await fetch(url, { headers })
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    throw new Error(`server at ${url} never accepted a connection`)
  }

  it('is absent unless opted in', async () => {
    server = archiveServer({ archive, port: 34290 })
    expect((await get('http://127.0.0.1:34290/stats/943')).status).toBe(404)
  })

  it('serves stats behind the token, and hides database errors', async () => {
    server = archiveServer({ archive, port: 34291, token: 't', stats: { pool: fakePool(true) } })
    expect((await get('http://127.0.0.1:34291/stats/943')).status).toBe(401)
    const res = await get('http://127.0.0.1:34291/stats/943', { authorization: 'Bearer t' })
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('secret')
  })

  it('answers 200 with the stats body', async () => {
    server = archiveServer({ archive, port: 34292, stats: { pool: fakePool() } })
    const res = await get('http://127.0.0.1:34292/stats/11155111?days=2')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ chainId: 11155111, total: 1000, last24h: 7 })
  })
})
