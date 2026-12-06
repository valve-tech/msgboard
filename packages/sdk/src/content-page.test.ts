import { describe, expect, it } from 'vitest'
import { MsgBoardClient } from './index.js'

/** A provider that serves a fixed list of pages and records every request. */
const pager = (pages: { content: Record<string, { hash: string }[]>; next: string | null }[]) => {
  const calls: { method: string; params: unknown[] }[] = []
  const provider = {
    request: async (arg: { method: string; params: unknown[] }) => {
      calls.push(arg)
      return arg.method === 'msgboard_contentPage' ? pages[calls.length - 1] : {}
    },
  }
  return { client: new MsgBoardClient(provider as never), calls }
}

describe('contentAll', () => {
  it('walks every page, passes next back as after, and merges categories', async () => {
    const { client, calls } = pager([
      { content: { '0xa': [{ hash: '0x1' }], '0xb': [{ hash: '0x2' }] }, next: '0x2' },
      { content: { '0xa': [{ hash: '0x3' }] }, next: null },
    ])
    const all = await client.contentAll({ fromBlock: 10n, toBlock: 255n, pageSize: 2 })
    expect(all).toEqual({ '0xa': [{ hash: '0x1' }, { hash: '0x3' }], '0xb': [{ hash: '0x2' }] })
    expect(calls.map((c) => c.params[0])).toEqual([
      { limit: 2, fromBlock: '0xa', toBlock: '0xff' },
      { limit: 2, fromBlock: '0xa', toBlock: '0xff', after: '0x2' },
    ])
  })

  it('defaults the page size to 296', async () => {
    const { client, calls } = pager([{ content: {}, next: null }])
    await client.contentAll()
    expect(calls[0]!.params[0]).toEqual({ limit: 296 })
  })
})

describe('content', () => {
  it('sends block numbers as hex quantities and the limit as a plain number', async () => {
    const { client, calls } = pager([])
    await client.content({ fromBlock: 16n, limit: 5 })
    expect(calls[0]!.params[0]).toEqual({ fromBlock: '0x10', limit: 5 })
  })
})
