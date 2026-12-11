import { describe, expect, it } from 'vitest'
import { isArgCountError, isMethodNotFound, keysetPages, type RpcCall } from './pages.js'

/** A call that answers each request from a fixed list of pages, and records the params. */
const serve = (pages: { next: string | null }[]) => {
  const seen: unknown[][] = []
  const call: RpcCall = async (_method, params) => {
    seen.push(params)
    return pages[seen.length - 1]
  }
  return { call, seen }
}

const collect = async (gen: AsyncGenerator<{ next: string | null }>) => {
  const out: { next: string | null }[] = []
  for await (const page of gen) out.push(page)
  return out
}

describe('keysetPages', () => {
  it('stops only when next is null: a short or empty page does not end the walk', async () => {
    const { call } = serve([{ next: '0x1' }, { next: '0x2' }, { next: null }])
    const pages = await collect(keysetPages(call, 'msgboard_contentPage', { limit: 1 }))
    expect(pages).toHaveLength(3)
  })

  it('passes next back as after, and leaves after out of the first request', async () => {
    const { call, seen } = serve([{ next: '0xAB' }, { next: null }])
    await collect(keysetPages(call, 'msgboard_contentPage', { limit: 5 }))
    expect(seen).toEqual([[{ limit: 5 }], [{ limit: 5, after: '0xAB' }]])
  })

  it('throws when next does not move past after, so the walk cannot loop', async () => {
    const { call } = serve([{ next: '0x5' }, { next: '0x4' }])
    await expect(collect(keysetPages(call, 'msgboard_contentPage', {}))).rejects.toThrow(/did not move past/)
  })

  it('throws on an answer with no next field', async () => {
    const call: RpcCall = async () => ({ content: {} })
    await expect(collect(keysetPages(call, 'msgboard_contentPage', {}))).rejects.toThrow(/no "next" field/)
  })

  it('stops at maxPages on a walk that never ends', async () => {
    let n = 0
    const call: RpcCall = async () => ({ next: `0x${(n += 1).toString(16)}` })
    await expect(collect(keysetPages(call, 'msgboard_contentPage', {}, { maxPages: 3 }))).rejects.toThrow(
      /passed 3 pages/,
    )
  })
})

describe('error classification', () => {
  it('reads -32601 through a wrapped cause and through .error', () => {
    expect(isMethodNotFound({ cause: { code: -32601 } })).toBe(true)
    expect(isMethodNotFound({ error: { code: -32601 } })).toBe(true)
    expect(isMethodNotFound(new Error('the method does not exist/is not available'))).toBe(true)
  })

  it('does not call an unrelated error a missing method', () => {
    expect(isMethodNotFound(new Error('HTTP 500'))).toBe(false)
  })

  it('matches the argument-count wording of erigon-pulse and the older node-check fallback', () => {
    expect(isArgCountError(new Error('too many arguments, want at most 0'))).toBe(true)
    expect(isArgCountError(new Error('invalid param 0'))).toBe(true)
    expect(isArgCountError(new Error('HTTP 500'))).toBe(false)
  })
})
