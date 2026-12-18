import type { ArchivedMessage, ArchiveQuery, ArchiveReader } from './archive.js'
import { pageBounds } from './page-bounds.js'

export type { ArchivedMessage, ArchiveQuery, ArchiveReader } from './archive.js'

/** The public archive behind msgboard.xyz. Anonymous, read-only, and reachable from a browser. */
export const PUBLIC_ARCHIVE_URL = 'https://archive.msgboard.xyz/v1/graphql'

export type ArchiveClientOptions = {
  /** A GraphQL endpoint that serves `message_archive`. Defaults to {@link PUBLIC_ARCHIVE_URL}. */
  url?: string
  /** Replaces the global `fetch`, for tests or a custom transport. */
  fetchImpl?: typeof fetch
}

type ArchiveResponse = {
  data?: { message_archive?: (Omit<ArchivedMessage, 'block_number'> & { block_number: string | number | null })[] }
  errors?: { message?: string }[]
}

const QUERY = `query Archive($where: message_archive_bool_exp!, $limit: Int!, $offset: Int!) {
  message_archive(where: $where, order_by: { first_seen_at: desc }, limit: $limit, offset: $offset) {
    hash chain_id category category_text data data_text block_number block_hash first_seen_at
  }
}`

const isCategoryHex = (category: string): boolean => /^0x[0-9a-f]{64}$/i.test(category)

/** Matches hex on the indexed `category` column alone; a bytes32 hex string can never be a decoded text. */
const categoryClause = (category: string | string[]): Record<string, unknown> => {
  const categories = [category].flat()
  const texts = categories.filter((value) => !isCategoryHex(value))
  const byHex = { category: { _in: categories.filter(isCategoryHex) } }
  if (texts.length === 0) return byHex
  return { _or: [byHex, { category_text: { _in: texts } }] }
}

const toWhere = (filter: ArchiveQuery): Record<string, unknown> => ({
  _and: [
    ...(filter.chainId !== undefined ? [{ chain_id: { _eq: filter.chainId } }] : []),
    ...(filter.category !== undefined ? [categoryClause(filter.category)] : []),
    ...(filter.since ? [{ first_seen_at: { _gte: filter.since.toISOString() } }] : []),
    ...(filter.until ? [{ first_seen_at: { _lte: filter.until.toISOString() } }] : []),
    ...(filter.contains ? [{ data_text: { _ilike: `%${filter.contains}%` } }] : []),
  ],
})

/**
 * Reads a historical archive over HTTP, with the same `query` as `createArchive` has over Postgres.
 *
 * Archived rows carry no nonce, so a reader cannot recheck their proof of work: the answer is only
 * as trustworthy as the server that gives it.
 *
 * @throws when the archive is unreachable, answers with an HTTP error, or rejects the query
 */
export const createArchiveClient = ({
  url = PUBLIC_ARCHIVE_URL,
  fetchImpl = fetch,
}: ArchiveClientOptions = {}): ArchiveReader => ({
  query: async (filter) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { where: toWhere(filter), ...pageBounds(filter) } }),
    })
    if (!response.ok) throw new Error(`archive returned HTTP ${response.status}`)
    const { data, errors } = (await response.json()) as ArchiveResponse
    if (errors?.length) throw new Error(errors[0]?.message ?? 'archive query failed')
    if (!data?.message_archive) throw new Error('archive answered without message_archive')
    // GraphQL sends bigint as a number; Postgres gives a string. Keep the string contract.
    return data.message_archive.map((row) => ({
      ...row,
      block_number: row.block_number === null ? null : String(row.block_number),
    }))
  },
})
