import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Hex } from 'viem'
import type { BoardClient } from '@msgboard/cosign'
import { decodePetition, derivePetitionId, isValidPetitionId } from '@msgboard/petition'
import { fetchPetitionIndex, fetchAllPetitionSignatures, fetchPetitionTally } from './read-side.js'
import { createPetition } from './petition-client.js'

const BASE = 'https://archive.test'
const ID = `0x${'ab'.repeat(32)}` as Hex

/** Records every requested URL; answers with `body`. */
const stubFetch = (body: (url: string) => unknown) => {
  const urls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url)
    return new Response(JSON.stringify(body(url)), { status: 200 })
  })
  return urls
}

afterEach(() => vi.unstubAllGlobals())

describe('read-side asks for the petition chain', () => {
  it('index, signatures and tally all carry chainId', async () => {
    const urls = stubFetch(() => ({ petitions: [], signatures: [], total: 0, count: 0, signers: [] }))
    await fetchPetitionIndex(369, BASE)
    await fetchAllPetitionSignatures({ id: ID, chainId: 369 }, BASE)
    await fetchPetitionTally({ id: ID, chainId: 943 }, BASE)
    expect(urls).toEqual([
      `${BASE}/petition/index?days=7&chainId=369`,
      `${BASE}/petition/${ID}/signatures?days=7&chainId=369&offset=0&limit=1000`,
      `${BASE}/petition/${ID}/tally?days=7&chainId=943`,
    ])
  })
})

describe('createPetition', () => {
  it('derives a chain-bound id and polls that chain index', async () => {
    let posted: Hex | null = null
    const board: BoardClient = {
      addMessage: async ({ data }) => {
        posted = data
        return '0x'
      },
      content: async () => ({}),
    }
    const urls = stubFetch(() => ({ petitions: posted ? [decodePetition(posted)] : [] }))
    const creator = '0x1111111111111111111111111111111111111111' as Hex
    const p = await createPetition(board, 'Mainnet petition', creator, 369, { readBase: BASE, intervalMs: 1 })

    expect(p.chainId).toBe(369)
    expect(p.id).toBe(derivePetitionId(p))
    expect(isValidPetitionId(p)).toBe(true)
    expect(urls.every((u) => u.endsWith('chainId=369'))).toBe(true)
  })
})
