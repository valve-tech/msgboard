import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Hex } from 'viem'
import { fetchSettledSigners } from './settled.js'

const BASE = 'https://indexer.example/graphql'
const PETITION_ID = `0x${'ab'.repeat(32)}` as Hex
const CHAIN_369 = 369
const DEPLOY_BLOCK_369 = 28250321
const SIGNER_A = `0x${'11'.repeat(20)}` as Hex
const SIGNER_B = `0x${'22'.repeat(20)}` as Hex

type Reply = { ok?: boolean; status?: number; body?: unknown; reject?: Error }

/** Each request gets the next reply in order: one per page of the petition signer query. */
function stubIndexer(replies: Reply[]): void {
  const queue = [...replies]
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const reply = queue.shift()
      if (!reply) throw new Error('unexpected extra request')
      if (reply.reject) throw reply.reject
      return { ok: reply.ok ?? true, status: reply.status ?? 200, json: async () => reply.body ?? {} }
    }),
  )
}

/** A full indexer answer: sync status, this page of the petition's rows, and the chain-level sample. */
function answer(options: {
  syncedBlock?: number | null
  signers?: Hex[]
  hasNextPage?: boolean
  endCursor?: string | null
  chainHasRows?: boolean
}): Reply {
  const status =
    options.syncedBlock === null
      ? {}
      : { pulsechain: { id: CHAIN_369, block: { number: options.syncedBlock ?? DEPLOY_BLOCK_369 + 100 } } }
  return {
    body: {
      data: {
        _meta: { status },
        petitionSignatures: {
          items: (options.signers ?? []).map((signer) => ({ signer })),
          pageInfo: { hasNextPage: options.hasNextPage ?? false, endCursor: options.endCursor ?? null },
        },
        chainRows: { items: options.chainHasRows ? [{ signer: SIGNER_A }] : [] },
      },
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetchSettledSigners', () => {
  it('returns unknown (null), not an empty list, when the indexer answers an error status', async () => {
    stubIndexer([{ ok: false, status: 502 }])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the request itself fails', async () => {
    stubIndexer([{ reject: new Error('network down') }])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the indexer has not synced the chain to its deploy block', async () => {
    stubIndexer([answer({ syncedBlock: DEPLOY_BLOCK_369 - 1, chainHasRows: true })])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the indexer does not index the chain at all', async () => {
    stubIndexer([answer({ syncedBlock: null, chainHasRows: true })])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the indexer holds no petitionSignatures rows for the chain', async () => {
    stubIndexer([answer({ chainHasRows: false })])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns known zero ([]) when the chain has rows but none name this petition', async () => {
    stubIndexer([answer({ signers: [], chainHasRows: true })])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toEqual([])
  })

  it('returns unknown (null) when no indexer address is configured', async () => {
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, '')).toBeNull()
  })

  it('follows the cursor across pages and returns every settled signer', async () => {
    stubIndexer([
      answer({ signers: [SIGNER_A], hasNextPage: true, endCursor: 'cursor-1', chainHasRows: true }),
      answer({ signers: [SIGNER_B], chainHasRows: true }),
    ])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toEqual([SIGNER_A, SIGNER_B])
  })

  it('returns unknown (null), rather than a partial list, when a later page fails', async () => {
    stubIndexer([
      answer({ signers: [SIGNER_A], hasNextPage: true, endCursor: 'cursor-1', chainHasRows: true }),
      { ok: false, status: 500 },
    ])
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })
})
