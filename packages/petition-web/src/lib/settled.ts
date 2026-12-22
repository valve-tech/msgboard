import type { Hex } from 'viem'
import { deployments } from '@msgboard/petition'
import { PETITION_INDEXER_URL } from './config.js'

/**
 * Signers the settlement indexer has recorded on-chain for one petition. `null` means UNKNOWN:
 * the indexer is unset, unreachable, errored, has not synced the petition's chain to its deploy
 * block, or holds no rows for the petition. A zero is never reported: no rows cannot be told apart
 * from an indexer that does not index the petition contract.
 */
export type SettledSigners = Hex[] | null

type GraphqlJson = { errors?: { message: string }[]; data?: Record<string, unknown> }
type SignerPage = {
  petitionSignatures?: {
    items: { signer: Hex }[]
    pageInfo: { hasNextPage: boolean; endCursor: string | null }
  }
}
type IndexerStatus = Record<string, { id: number; block: { number: number } }>

const STATUS_QUERY = 'query { _meta { status } }'
const SIGNERS_QUERY = `query($chainId: Int!, $petitionId: String!, $after: String) {
    petitionSignatures(where: { chainId: $chainId, petitionId: $petitionId }, orderBy: "blockNumber", orderDirection: "asc", limit: 1000, after: $after) {
      items { signer }
      pageInfo { hasNextPage endCursor }
    }
  }`

/** Posts one GraphQL request. Throws on a non-OK status, a GraphQL error, or a network failure. */
async function postGraphql(base: string, query: string, variables: Record<string, unknown>): Promise<GraphqlJson> {
  const res = await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`settlement indexer answered ${res.status}`)
  const json = (await res.json()) as GraphqlJson
  if (json.errors?.length) throw new Error(json.errors[0]?.message ?? 'settlement indexer error')
  return json
}

/** The block the indexer has synced to for `chainId`, or null when it does not index that chain. */
async function syncedBlockFor(base: string, chainId: number): Promise<number | null> {
  const json = await postGraphql(base, STATUS_QUERY, {})
  const status = (json.data?._meta as { status?: IndexerStatus } | undefined)?.status
  const network = status && Object.values(status).find((entry) => entry.id === chainId)
  return network ? network.block.number : null
}

/** Every signer page for one petition, following the cursor until there is no next page. */
async function allSettledSigners(base: string, chainId: number, petitionId: Hex): Promise<Hex[]> {
  const out: Hex[] = []
  let after: string | null = null
  for (;;) {
    const json = await postGraphql(base, SIGNERS_QUERY, { chainId, petitionId, after })
    const page = (json.data as SignerPage | undefined)?.petitionSignatures
    if (!page) throw new Error('settlement indexer returned no petitionSignatures page')
    out.push(...page.items.map((item) => item.signer))
    if (!page.pageInfo.hasNextPage) return out
    after = page.pageInfo.endCursor
  }
}

/**
 * The on-chain (settled) signers for a petition, from the settlement indexer. Returns `null`
 * (unknown) on any failure, before the indexer reaches the chain's deploy block, or with no rows,
 * so a broken, unsynced, or unconfigured indexer never reads as "nothing settled".
 */
export async function fetchSettledSigners(
  chainId: number,
  petitionId: Hex,
  base: string = PETITION_INDEXER_URL,
): Promise<SettledSigners> {
  const deployBlock = deployments[chainId]?.deployBlock
  if (!base || deployBlock === undefined) return null
  try {
    const syncedBlock = await syncedBlockFor(base, chainId)
    if (syncedBlock === null || syncedBlock < deployBlock) return null
    const signers = await allSettledSigners(base, chainId, petitionId)
    return signers.length > 0 ? signers : null
  } catch {
    return null
  }
}
