import { createChallengeSearch, difficulty, type Stamper } from '@msgboard/sdk'
import { describe, expect, it } from 'vitest'
import { hashOf } from './fakes.js'

// The worker is a compiled file, so this tests the build. `npm test` builds first.
const { stampInWorker } = (await import(String(new URL('../dist/stamper.js', import.meta.url)))) as {
  stampInWorker: (signal: AbortSignal) => Stamper
}
const input = { category: hashOf(1), data: '0x6869', blockHash: hashOf(2), workMultiplier: 1n } as const

describe('stampInWorker', () => {
  it('finds the same stamp as the JavaScript search', async () => {
    const factors = { workMultiplier: 1n, workDivisor: 1_000_000n }
    const search = createChallengeSearch({ ...input, ...factors, nonce: 0n, version: 1 })
    let expected = null
    while (!expected) expected = search.next(difficulty(factors, 2))
    const { hash } = await stampInWorker(new AbortController().signal)({ ...input, ...factors })
    expect(hash).toBe(expected)
  })

  it('leaves this thread free, and stops when cancelled', async () => {
    const cancel = new AbortController()
    // Far more work than could ever finish here.
    const work = stampInWorker(cancel.signal)({ ...input, workDivisor: 1n })
    setTimeout(() => cancel.abort(), 100)
    await expect(work).rejects.toThrow(/stopped/)
  })
})
