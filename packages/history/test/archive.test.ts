import { describe, expect, it } from 'vitest'
import { stringToHex } from 'viem'
import { createArchive, type Queryable } from '../src/archive.js'
import type { RPCMessage } from '@msgboard/sdk'

const fakePool = (rowsByCall: unknown[][]): Queryable & { calls: { text: string; params?: unknown[] }[] } => {
  const calls: { text: string; params?: unknown[] }[] = []
  let i = 0
  return {
    calls,
    query: async (text: string, params?: unknown[]) => {
      calls.push({ text, params })
      const rows = rowsByCall[i] ?? []
      i += 1
      return { rows }
    },
  }
}

const message = (over: Partial<RPCMessage> = {}): RPCMessage =>
  ({
    version: '0x1',
    blockHash: '0xabc',
    blockNumber: '0x10',
    category: stringToHex('lorem', { size: 32 }),
    data: stringToHex('hello world', { size: 11 }),
    hash: '0xdeadbeef',
    nonce: '0x5',
    workMultiplier: '0x2710',
    workDivisor: '0xf4240',
    ...over,
  }) as RPCMessage

describe('createArchive', () => {
  it('migrate creates the message_archive table and indexes', async () => {
    const pool = fakePool([[], [], [], [], [], []])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.migrate()
    expect(pool.calls[0].text).toMatch(/create table if not exists message_archive/i)
    // The decoded-data column is `data_text`, mirroring `category`/`category_text`.
    expect(pool.calls[0].text).toMatch(/data_text/i)
    expect(pool.calls.some((c) => /create index/i.test(c.text))).toBe(true)
    // Both sides of the category OR need an index, or a sparse day scans the whole table.
    expect(pool.calls.some((c) => /on message_archive \(category_text\)/i.test(c.text))).toBe(true)
  })

  it('migrate renames the legacy `content` column to `data_text` in place', async () => {
    const pool = fakePool([[], [], [], [], [], []])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.migrate()
    // Existing databases carry the old `content` column; the guarded rename brings
    // them onto the new name without dropping data or breaking a fresh table.
    expect(pool.calls.some((c) => /rename column content to data_text/i.test(c.text))).toBe(true)
  })

  it('record upserts on (hash, chain_id) with decoded data text', async () => {
    const pool = fakePool([[]])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.record(message(), 943)
    const call = pool.calls[0]
    expect(call.text).toMatch(/insert into message_archive/i)
    expect(call.text).toMatch(/on conflict \(hash, chain_id\) do nothing/i)
    // params: hash, chain_id, category, category_text, data, data_text, block_number, block_hash
    expect(call.params?.[0]).toBe('0xdeadbeef')
    expect(call.params?.[1]).toBe(943)
    expect(call.params?.[3]).toBe('lorem') // decoded category text
    expect(call.params?.[5]).toBe('hello world') // decoded data text
  })

  it('record leaves blobs with control characters as null text', async () => {
    const pool = fakePool([[]])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.record(message({ data: '0x0102' }), 1) // control bytes, not printable
    expect(pool.calls[0].params?.[5]).toBeNull() // data_text stays null
  })

  it('record keeps text with line breaks and tabs, and rejects bytes that are not text', async () => {
    const pool = fakePool([[], [], []])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.record(message({ data: stringToHex('Release notes\n\tversion 2\r\n') }), 1)
    await archive.record(message({ data: '0xf7720daa' }), 1)
    await archive.record(message({ data: stringToHex('caf\u00e9 \u{1f44b}') }), 1)
    expect(pool.calls.map(({ params }) => params?.[5])).toEqual(['Release notes\n\tversion 2', null, 'caf\u00e9 \u{1f44b}'])
  })

  it('prune deletes rows older than the retention window', async () => {
    const pool = fakePool([[]])
    const archive = createArchive({ pool, retention: { days: 30 } })
    await archive.prune()
    expect(pool.calls[0].text).toMatch(/delete from message_archive/i)
    expect(pool.calls[0].text).toMatch(/30 days/i)
  })

  it('query builds a filtered select and returns rows', async () => {
    const pool = fakePool([[{ hash: '0x1' }]])
    const archive = createArchive({ pool, retention: { days: 365 } })
    const rows = await archive.query({ chainId: 943, category: 'lorem', limit: 10 })
    expect(rows).toEqual([{ hash: '0x1' }])
    expect(pool.calls[0].text).toMatch(/select .* from message_archive/i)
    expect(pool.calls[0].text).toMatch(/where/i)
    expect(pool.calls[0].text).toMatch(/order by first_seen_at desc/i)
  })

  it('query matches any category in a list, as hex or text', async () => {
    const pool = fakePool([[]])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.query({ chainId: 943, category: ['0xab', 'lorem'] })
    expect(pool.calls[0].text).toContain('(category = ANY($2::text[]) OR category_text = ANY($2::text[]))')
    expect(pool.calls[0].params).toEqual([943, ['0xab', 'lorem']])
  })

  it('query matches uppercase hex, and treats wildcards in a text search as text', async () => {
    const pool = fakePool([[]])
    const upper = `0x${'AB'.repeat(32)}`
    await createArchive({ pool, retention: { days: 365 } }).query({ hash: upper, category: upper, contains: '50%' })
    expect(pool.calls[0].params).toEqual([upper.toLowerCase(), [upper.toLowerCase()], '%50\\%%'])
  })

  it('count applies the same filters and no page', async () => {
    const pool = fakePool([[{ count: 7 }]])
    const archive = createArchive({ pool, retention: { days: 365 } })
    expect(await archive.count({ hash: '0x1', chainId: 943, limit: 1 })).toBe(7)
    expect(pool.calls[0].text).toBe(
      'SELECT count(*)::int AS count FROM message_archive WHERE hash = $1 AND chain_id = $2',
    )
    expect(pool.calls[0].params).toEqual(['0x1', 943])
  })

  it('query clamps an out-of-range limit to the 1000 ceiling', async () => {
    const pool = fakePool([[]])
    const archive = createArchive({ pool, retention: { days: 365 } })
    await archive.query({ limit: 999_999 })
    expect(pool.calls[0].text).toMatch(/limit 1000/i)
  })
})
