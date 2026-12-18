import { describe, expect, it, vi } from 'vitest'
import { createArchiveClient, PUBLIC_ARCHIVE_URL } from '../src/client.js'

const HEX = `0x${'ab'.repeat(32)}`
const row = {
  hash: '0x1',
  chain_id: 369,
  category: HEX,
  category_text: null,
  data: '0x68656c6c6f',
  data_text: 'hello',
  block_number: 28342062,
  block_hash: '0x2',
  first_seen_at: '2026-12-18T22:03:01.092758+00:00',
}

/** A fake `fetch` that gives one answer and records every request. */
const serving = (body: unknown, status = 200) => {
  const calls: { url: string; variables: { where: { _and: unknown[] }; limit: number; offset: number } }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, variables: JSON.parse(String(init.body)).variables })
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('createArchiveClient', () => {
  it('sends every filter to the public archive and returns rows in the Postgres shape', async () => {
    const { calls, fetchImpl } = serving({ data: { message_archive: [row] } })
    const rows = await createArchiveClient({ fetchImpl }).query({
      chainId: 369,
      category: 'lorem',
      contains: 'hel',
      since: new Date('2026-01-01'),
      until: new Date('2026-02-01'),
      limit: 20,
      offset: 40,
    })

    expect(rows).toEqual([{ ...row, block_number: '28342062' }])
    expect(calls[0]!.url).toBe(PUBLIC_ARCHIVE_URL)
    expect(calls[0]!.variables).toEqual({
      where: {
        _and: [
          { chain_id: { _eq: 369 } },
          { _or: [{ category: { _in: [] } }, { category_text: { _in: ['lorem'] } }] },
          { first_seen_at: { _gte: '2026-01-01T00:00:00.000Z' } },
          { first_seen_at: { _lte: '2026-02-01T00:00:00.000Z' } },
          { data_text: { _ilike: '%hel%' } },
        ],
      },
      limit: 20,
      offset: 40,
    })
  })

  it('matches hex categories on the indexed column only', async () => {
    const { calls, fetchImpl } = serving({ data: { message_archive: [] } })
    await createArchiveClient({ fetchImpl }).query({ category: [HEX, HEX] })
    expect(calls[0]!.variables.where).toEqual({ _and: [{ category: { _in: [HEX, HEX] } }] })
  })

  it('matches uppercase hex, and treats wildcards in a text search as text', async () => {
    const { calls, fetchImpl } = serving({ data: { message_archive: [] } })
    const upper = `0x${'AB'.repeat(32)}`
    await createArchiveClient({ fetchImpl }).query({ hash: upper, category: upper, contains: '50%_\\' })
    expect(calls[0]!.variables.where).toEqual({
      _and: [{ hash: { _eq: HEX } }, { category: { _in: [HEX] } }, { data_text: { _ilike: '%50\\%\\_\\\\%' } }],
    })
  })

  it('gives up on an archive that never answers', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new Error('too slow')))
    const fetchImpl = (async (_: string, { signal }: RequestInit) => signal!.throwIfAborted()) as unknown as typeof fetch
    await expect(createArchiveClient({ fetchImpl }).query({})).rejects.toThrow(/too slow/)
    timeout.mockRestore()
  })

  it('bounds the page the same way Postgres does', async () => {
    const { calls, fetchImpl } = serving({ data: { message_archive: [] } })
    const archive = createArchiveClient({ fetchImpl })
    await archive.query({})
    await archive.query({ limit: 5000, offset: -3 })
    expect(calls.map(({ variables: { limit, offset } }) => ({ limit, offset }))).toEqual([
      { limit: 100, offset: 0 },
      { limit: 1000, offset: 0 },
    ])
  })

  it('finds one message by hash, and counts matches without a page', async () => {
    const byHash = serving({ data: { message_archive: [row] } })
    await createArchiveClient({ fetchImpl: byHash.fetchImpl }).query({ hash: '0x1', chainId: 369 })
    expect(byHash.calls[0]!.variables.where).toEqual({ _and: [{ hash: { _eq: '0x1' } }, { chain_id: { _eq: 369 } }] })

    const counted = serving({ data: { message_archive_aggregate: { aggregate: { count: 0 } } } })
    expect(await createArchiveClient({ fetchImpl: counted.fetchImpl }).count({ chainId: 369, limit: 5 })).toBe(0)
    expect(counted.calls[0]!.variables).toEqual({ where: { _and: [{ chain_id: { _eq: 369 } }] } })
  })

  it('throws on an HTTP error, a GraphQL error, and an answer without rows', async () => {
    const query = (body: unknown, status?: number) =>
      createArchiveClient({ fetchImpl: serving(body, status).fetchImpl }).query({})
    await expect(query({}, 502)).rejects.toThrow(/502/)
    await expect(query({ errors: [{ message: 'field not found' }] })).rejects.toThrow(/field not found/)
    await expect(query({})).rejects.toThrow(/without message_archive/)
  })
})
