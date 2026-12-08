import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { stringToHex, keccak256, numberToHex, type Hex } from 'viem'
import type { Content } from '@msgboard/sdk'

/** Activity tab — board stats computed from the shared 20s content snapshot. */

const named = stringToHex('gasmoneyplease', { size: 32 })
const hashed = keccak256(stringToHex('cosign'))
const msg = (block: number, text: string, n: number) => ({
  blockNumber: numberToHex(block),
  hash: numberToHex(n, { size: 32 }),
  data: stringToHex(text),
})
const content = {
  [named]: [msg(100, 'hello board', 1), msg(150, 'second', 2)],
  [hashed]: [msg(220, 'newest', 3)],
} as unknown as Content

beforeEach(async () => {
  localStorage.clear()
  cleanup()
  const { useChainStore } = await import('../src/stores/chain')
  useChainStore.setState({
    chainOption: 'pulsechainV4',
    content,
    latestBlockNumber: 230n,
  })
})
afterEach(() => cleanup())

describe('boardActivity', () => {
  it('counts totals, sorts categories and posts, and buckets every post', async () => {
    const { boardActivity } = await import('../src/components/Activity')
    const a = boardActivity(content, 230n)
    expect(a.total).toBe(3)
    expect(a.categories.map((c) => c.count)).toEqual([2, 1])
    expect(a.latest.map((p) => p.block)).toEqual([220n, 150n, 100n])
    expect(a.buckets).toHaveLength(12)
    expect(a.buckets.reduce((n, b) => n + b.count, 0)).toBe(3)
    expect(a.buckets[0].from).toBe(100n)
    expect(a.buckets[11].to).toBe(230n)
  })

  it('handles an empty board', async () => {
    const { boardActivity } = await import('../src/components/Activity')
    expect(boardActivity({} as Content, 5n)).toMatchObject({
      total: 0,
      categories: [],
      latest: [],
      buckets: [],
    })
  })
})

const stats = {
  chainId: 943,
  total: 1514805,
  last24h: 6268,
  firstSeen: '2026-06-06T01:02:03.000Z',
  days: [
    { day: '2026-12-06', count: 10 },
    { day: '2026-12-07', count: 0 },
  ],
}
const serving = (body: unknown, ok = true) => {
  const urls: string[] = []
  const impl = (async (url: string) => {
    urls.push(url)
    return { ok, status: ok ? 200 : 502, json: async () => body } as Response
  }) as unknown as typeof fetch
  return { impl, urls }
}

describe('Activity tab', () => {
  it('renders the archive history for the selected chain', async () => {
    const { Activity } = await import('../src/components/Activity')
    const { impl, urls } = serving(stats)
    render(<Activity fetchImpl={impl} />)
    expect(await screen.findByText('1,514,805')).toBeTruthy()
    expect(screen.getByText('6,268')).toBeTruthy()
    expect(screen.getByText('2026-06-06')).toBeTruthy()
    expect(screen.getByLabelText('messages per day').children).toHaveLength(2)
    expect(urls).toEqual(['https://cosign-archive.msgboard.xyz/stats/943?days=30'])
    // the live section stays
    expect(screen.getByText('hello board')).toBeTruthy()
  })

  it('keeps the live section and shows a note when the archive is down', async () => {
    const { Activity } = await import('../src/components/Activity')
    render(<Activity fetchImpl={serving({}, false).impl} />)
    await waitFor(() => expect(screen.getByText('History is unavailable right now.')).toBeTruthy())
    expect(screen.getByText('hello board')).toBeTruthy()
  })

  it('renders totals, a readable category, a hashed category, and post previews', async () => {
    const { Activity } = await import('../src/components/Activity')
    render(<Activity fetchImpl={serving(stats).impl} />)
    expect(screen.getByText('3')).toBeTruthy()
    expect(screen.getAllByText('gasmoneyplease').length).toBeGreaterThan(0)
    expect(screen.getAllByText(`${(hashed as Hex).slice(0, 10)}…${hashed.slice(-6)}`).length).toBeGreaterThan(0)
    expect(screen.getByText('hello board')).toBeTruthy()
    expect(screen.getByText('10 blocks ago')).toBeTruthy()
    await screen.findByText('1,514,805')
  })

  it('is a tab in Try it', async () => {
    const { TryIt } = await import('../src/components/TryIt')
    render(<TryIt />)
    expect(screen.getByRole('tab', { name: /activity/i })).toBeTruthy()
  })
})
