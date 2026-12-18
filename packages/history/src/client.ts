import type { ArchiveCounter, ArchivedMessage, ArchiveQuery, ArchiveReader } from './archive.js'
import { containsPattern, splitCategories } from './filters.js'
import { pageBounds } from './page-bounds.js'

export type { ArchiveCounter, ArchivedMessage, ArchiveQuery, ArchiveReader } from './archive.js'

/** The public archive behind msgboard.xyz. Anonymous, read-only, and reachable from a browser. */
export const PUBLIC_ARCHIVE_URL = 'https://archive.msgboard.xyz/v1/graphql'

export type ArchiveClientOptions = {
  /** A GraphQL endpoint that serves `message_archive`. Defaults to {@link PUBLIC_ARCHIVE_URL}. */
  url?: string
  /** Replaces the global `fetch`, for tests or a custom transport. */
  fetchImpl?: typeof fetch
}

type GraphqlRow = Omit<ArchivedMessage, 'block_number'> & { block_number: string | number | null }
type QueryData = { message_archive?: GraphqlRow[] }
type CountData = { message_archive_aggregate?: { aggregate?: { count?: number } } }

const QUERY = `query Archive($where: message_archive_bool_exp!, $limit: Int!, $offset: Int!) {
  message_archive(where: $where, order_by: { first_seen_at: desc }, limit: $limit, offset: $offset) {
    hash chain_id category category_text data data_text block_number block_hash first_seen_at
  }
}`

const COUNT = `query ArchiveCount($where: message_archive_bool_exp!) {
  message_archive_aggregate(where: $where) { aggregate { count } }
}`

/** A server that accepts the request and never answers must not hold the caller. */
const TIMEOUT_MS = 20_000

/** Matches hex on the indexed `category` column alone; a bytes32 hex string can never be a decoded text. */
const categoryClause = (category: string | string[]): Record<string, unknown> => {
  const { hex, text } = splitCategories(category)
  const byHex = { category: { _in: hex } }
  if (text.length === 0) return byHex
  return { _or: [byHex, { category_text: { _in: text } }] }
}

const toWhere = (filter: ArchiveQuery): Record<string, unknown> => ({
  _and: [
    ...(filter.hash !== undefined ? [{ hash: { _eq: filter.hash.toLowerCase() } }] : []),
    ...(filter.chainId !== undefined ? [{ chain_id: { _eq: filter.chainId } }] : []),
    ...(filter.category !== undefined ? [categoryClause(filter.category)] : []),
    ...(filter.since ? [{ first_seen_at: { _gte: filter.since.toISOString() } }] : []),
    ...(filter.until ? [{ first_seen_at: { _lte: filter.until.toISOString() } }] : []),
    ...(filter.contains ? [{ data_text: { _ilike: containsPattern(filter.contains) } }] : []),
  ],
})

/**
 * Reads a historical archive over HTTP, with the same `query` and `count` as `createArchive` has over Postgres.
 *
 * Archived rows carry no nonce, so a reader cannot recheck their proof of work: the answer is only
 * as trustworthy as the server that gives it.
 *
 * @throws when the archive is unreachable, takes longer than 20 seconds, answers with an HTTP error, or rejects the query
 */
export const createArchiveClient = ({
  url = PUBLIC_ARCHIVE_URL,
  fetchImpl = fetch,
}: ArchiveClientOptions = {}): ArchiveReader & ArchiveCounter => {
  const request = async <T>(query: string, variables: Record<string, unknown>): Promise<T | undefined> => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`archive returned HTTP ${response.status}`)
    const { data, errors } = (await response.json()) as { data?: T; errors?: { message?: string }[] }
    if (errors?.length) throw new Error(errors[0]?.message ?? 'archive query failed')
    return data
  }

  return {
    query: async (filter) => {
      const data = await request<QueryData>(QUERY, { where: toWhere(filter), ...pageBounds(filter) })
      if (!data?.message_archive) throw new Error('archive answered without message_archive')
      // GraphQL sends bigint as a number; Postgres gives a string. Keep the string contract.
      return data.message_archive.map((row) => ({
        ...row,
        block_number: row.block_number === null ? null : String(row.block_number),
      }))
    },
    count: async (filter) => {
      const data = await request<CountData>(COUNT, { where: toWhere(filter) })
      const count = data?.message_archive_aggregate?.aggregate?.count
      if (count === undefined) throw new Error('archive answered without a count')
      return count
    },
  }
}
