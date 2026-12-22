import type { Hex } from 'viem'
import { deployments } from '@msgboard/petition'
import { PETITION_INDEXER_URL } from './config.js'

/**
 * Signers the settlement indexer has recorded on-chain for one petition. `null` means UNKNOWN:
 * the indexer is unset, unreachable, errored, has not synced the petition's chain to its deploy
 * block, or holds no petitionSignatures rows for that chain at all (it does not index the contract).
 * `[]` means KNOWN ZERO: the indexer indexes the chain but holds no signature for this petition.
 */
export type SettledSigners = Hex[] | null

type GraphqlJson = { errors?: { message: string }[]; data?: Record<string, unknown> }
type IndexerStatus = Record<string, { id: number; block: { number: number } }>
type SignerItems = { items: { signer: Hex }[] }
type PageData = {
  _meta?: { status?: IndexerStatus }
  petitionSignatures?: SignerItems & { pageInfo: { hasNextPage: boolean; endCursor: string | null } }
  chainRows?: SignerItems
}

/**
 * One request per page. `chainRows` is a second, aliased root field (limit 1, filtered by chain
 * only) so the "does the indexer index this chain at all" answer costs no extra round trip.
 */
const PAGE_QUERY = `query($chainId: Int!, $petitionId: String!, $after: String) {
    _meta { status }
    petitionSignatures(where: { chainId: $chainId, petitionId: $petitionId }, orderBy: "blockNumber", orderDirection: "asc", limit: 1000, after: $after) {
      items { signer }
      pageInfo { hasNextPage endCursor }
    }
    chainRows: petitionSignatures(where: { chainId: $chainId }, limit: 1) { items { signer } }
  }`

/** Posts one GraphQL request. Throws on a non-OK status, a GraphQL error, or a network failure. */
async function postGraphql(base: string, variables: Record<string, unknown>): Promise<PageData> {
  const res = await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: PAGE_QUERY, variables }),
  })
  if (!res.ok) throw new Error(`settlement indexer answered ${res.status}`)
  const json = (await res.json()) as GraphqlJson
  if (json.errors?.length) throw new Error(json.errors[0]?.message ?? 'settlement indexer error')
  if (!json.data) throw new Error('settlement indexer returned no data')
  return json.data as PageData
}

/** The block the indexer has synced to for `chainId`, or null when it does not index that chain. */
function syncedBlockOf(data: PageData, chainId: number): number | null {
  const status = data._meta?.status
  const network = status && Object.values(status).find((entry) => entry.id === chainId)
  return network ? network.block.number : null
}

/**
 * The on-chain (settled) signers for a petition, from the settlement indexer.
 *
 * Returns `null` (unknown) on any failure, before the indexer reaches the chain's deploy block,
 * or when the indexer holds no petitionSignatures rows for the chain (it does not index the
 * contract). Returns `[]` (known zero) when the chain has rows but none name this petition.
 */
export async function fetchSettledSigners(
  chainId: number,
  petitionId: Hex,
  base: string = PETITION_INDEXER_URL,
): Promise<SettledSigners> {
  const deployBlock = deployments[chainId]?.deployBlock
  if (!base || deployBlock === undefined) return null
  try {
    const first = await postGraphql(base, { chainId, petitionId, after: null })
    const syncedBlock = syncedBlockOf(first, chainId)
    if (syncedBlock === null || syncedBlock < deployBlock) return null
    const signers: Hex[] = []
    let page: PageData = first
    for (;;) {
      const pageRows = page.petitionSignatures
      if (!pageRows) throw new Error('settlement indexer returned no petitionSignatures page')
      signers.push(...pageRows.items.map((item) => item.signer))
      if (!pageRows.pageInfo.hasNextPage) break
      page = await postGraphql(base, { chainId, petitionId, after: pageRows.pageInfo.endCursor })
    }
    if (signers.length > 0) return signers
    const chainIndexed = (first.chainRows?.items.length ?? 0) > 0
    return chainIndexed ? [] : null
  } catch {
    return null
  }
}
