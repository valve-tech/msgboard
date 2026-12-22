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

/** Routes the two queries by content: `_meta` status vs the petition signer pages. */
function stubIndexer(options: { status: Reply; signers?: Reply[] }): void {
  const signerReplies = [...(options.signers ?? [])]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      const isStatus = JSON.parse(init.body).query.includes('_meta')
      const reply = isStatus ? options.status : signerReplies.shift()
      if (reply?.reject) throw reply.reject
      return {
        ok: reply?.ok ?? true,
        status: reply?.status ?? 200,
        json: async () => reply?.body ?? {},
      }
    }),
  )
}

const statusAt = (blockNumber: number): Reply => ({
  body: { data: { _meta: { status: { pulsechain: { id: CHAIN_369, block: { number: blockNumber } } } } } },
})
const page = (signers: Hex[], hasNextPage: boolean, endCursor: string | null): Reply => ({
  body: {
    data: {
      petitionSignatures: {
        items: signers.map((signer) => ({ signer })),
        pageInfo: { hasNextPage, endCursor },
      },
    },
  },
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetchSettledSigners', () => {
  it('returns unknown (null), not an empty list, when the indexer answers an error status', async () => {
    stubIndexer({ status: { ok: false, status: 502 } })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the request itself fails', async () => {
    stubIndexer({ status: { reject: new Error('network down') } })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the indexer has not synced the chain to its deploy block', async () => {
    stubIndexer({ status: statusAt(DEPLOY_BLOCK_369 - 1) })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when the indexer does not index the chain at all', async () => {
    stubIndexer({ status: { body: { data: { _meta: { status: {} } } } } })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('returns unknown (null) when no indexer address is configured', async () => {
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, '')).toBeNull()
  })

  it('returns unknown (null), not zero, when the indexer is caught up but holds no rows', async () => {
    stubIndexer({ status: statusAt(DEPLOY_BLOCK_369 + 100), signers: [page([], false, null)] })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })

  it('follows the cursor across pages and returns every settled signer', async () => {
    stubIndexer({
      status: statusAt(DEPLOY_BLOCK_369 + 100),
      signers: [page([SIGNER_A], true, 'cursor-1'), page([SIGNER_B], false, null)],
    })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toEqual([SIGNER_A, SIGNER_B])
  })

  it('returns unknown (null) when a later page fails, rather than a partial list', async () => {
    stubIndexer({
      status: statusAt(DEPLOY_BLOCK_369 + 100),
      signers: [page([SIGNER_A], true, 'cursor-1'), { ok: false, status: 500 }],
    })
    expect(await fetchSettledSigners(CHAIN_369, PETITION_ID, BASE)).toBeNull()
  })
})
