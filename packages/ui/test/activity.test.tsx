import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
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
    expect(a.buckets[11].to).toBeGreaterThanOrEqual(230n)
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

describe('Activity tab', () => {
  it('renders totals, a readable category, a hashed category, and post previews', async () => {
    const { Activity } = await import('../src/components/Activity')
    render(<Activity />)
    expect(screen.getByText('3')).toBeTruthy()
    expect(screen.getAllByText('gasmoneyplease').length).toBeGreaterThan(0)
    expect(screen.getAllByText(`${(hashed as Hex).slice(0, 10)}…${hashed.slice(-6)}`).length).toBeGreaterThan(0)
    expect(screen.getByText('hello board')).toBeTruthy()
    expect(screen.getByText('10 blocks ago')).toBeTruthy()
  })

  it('is a tab in Try it', async () => {
    const { TryIt } = await import('../src/components/TryIt')
    render(<TryIt />)
    expect(screen.getByRole('tab', { name: /activity/i })).toBeTruthy()
  })
})
