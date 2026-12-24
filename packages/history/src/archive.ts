import { type Hex, hexToBytes } from 'viem'
import type { RPCMessage } from '@msgboard/sdk'
import { containsPattern, splitCategories } from './filters.js'
import { pageBounds } from './page-bounds.js'

/** The minimal `pg`-compatible surface this package needs — a `Pool` or `Client` satisfies it. */
export type Queryable = {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>
}

export type ArchiveRetention = {
  /** Rows older than this many days are pruned. */
  days: number
}

export type ArchiveOptions = {
  pool: Queryable
  retention: ArchiveRetention
}

/** Filters for querying the historical archive. */
export type ArchiveQuery = {
  /** One message, by its hash. */
  hash?: string
  chainId?: number
  /** A bytes32 hex category or its decoded text. A list matches any of them. */
  category?: string | string[]
  since?: Date
  until?: Date
  /** Substring match on the decoded message data (the `data_text` column). */
  contains?: string
  limit?: number
  offset?: number
}

/** A row of the historical archive. */
export type ArchivedMessage = {
  hash: string
  chain_id: number
  category: string | null
  category_text: string | null
  data: string | null
  data_text: string | null
  block_number: string | null
  block_hash: string | null
  first_seen_at: string
}

/** The read half: what both the Postgres archive and the HTTP client provide. */
export type ArchiveReader = {
  /** Returns matching rows, newest first, bounded to at most 1000. */
  query(filter: ArchiveQuery): Promise<ArchivedMessage[]>
}

/** Counts without reading rows. Separate from {@link ArchiveReader}, so a reader need not provide it. */
export type ArchiveCounter = {
  /** Counts every matching row. Ignores `limit` and `offset`. */
  count(filter: ArchiveQuery): Promise<number>
}

/** The archive's read/write surface. */
export type Archive = ArchiveReader & {
  /** Creates the table and indexes. Call once at startup. */
  migrate(): Promise<void>
  /** Records a message seen on `chainId`. Idempotent on `(hash, chain_id)`. */
  record(message: RPCMessage, chainId: number): Promise<void>
  /** Deletes rows older than the retention window. */
  prune(): Promise<void>
}

/** Builds the WHERE clause and its parameters. Every value is a parameter, never interpolated. */
const toWhere = (filter: ArchiveQuery): { where: string; params: unknown[] } => {
  const clauses: string[] = []
  const params: unknown[] = []
  const add = (clause: string, value: unknown): void => {
    params.push(value)
    clauses.push(clause.replace(/\$\?/g, `$${params.length}`))
  }
  if (filter.hash !== undefined) add('hash = $?', filter.hash.toLowerCase())
  if (filter.chainId !== undefined) add('chain_id = $?', filter.chainId)
  if (filter.category !== undefined) {
    const { hex, text } = splitCategories(filter.category)
    add('(category = ANY($?::text[]) OR category_text = ANY($?::text[]))', [...hex, ...text])
  }
  if (filter.since) add('first_seen_at >= $?', filter.since.toISOString())
  if (filter.until) add('first_seen_at <= $?', filter.until.toISOString())
  if (filter.contains) add('data_text ILIKE $?', containsPattern(filter.contains))
  return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

/**
 * Decodes a hex blob to text, stripping null padding. Returns null when the bytes are not valid UTF-8 or
 * hold a control character other than a tab or a line break.
 */
const tryDecodeText = (hex: Hex): string | null => {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(hex)).replace(/\0+$/g, '').trim()
    if (text.length === 0) return null
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) return null
    return text
  } catch {
    return null
  }
}

/**
 * The historical index of every message seen flowing through the board. An
 * ever-growing table, pruned to a retention window (default one year). `record`
 * is idempotent on `(hash, chain_id)`. Call `migrate()` once at startup.
 *
 * This is the storage core behind `@msgboard/relayer`'s `postgresArchiveSink`
 * (which adapts it to the relayer's sink interface) and `archiveServer` (which
 * exposes `query` over HTTP).
 */
export const createArchive = (options: ArchiveOptions): Archive & ArchiveCounter => {
  const { pool } = options
  const retentionDays = options.retention.days

  const migrate = async (): Promise<void> => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS message_archive (
        hash          TEXT NOT NULL,
        chain_id      INTEGER NOT NULL,
        category      TEXT,
        category_text TEXT,
        data          TEXT,
        data_text     TEXT,
        block_number  BIGINT,
        block_hash    TEXT,
        first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (hash, chain_id)
      )`,
    )
    // The decoded-data column was originally named `content`; it is now `data_text`
    // to mirror `category`/`category_text` and the node's own `data` field key.
    // Rename in place on existing databases — guarded so it runs at most once and
    // never fires on a fresh table (which is already created with `data_text`).
    await pool.query(
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'message_archive' AND column_name = 'content'
         ) AND NOT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'message_archive' AND column_name = 'data_text'
         ) THEN
           ALTER TABLE message_archive RENAME COLUMN content TO data_text;
         END IF;
       END $$`,
    )
    await pool.query(`CREATE INDEX IF NOT EXISTS message_archive_seen_idx ON message_archive (first_seen_at)`)
    await pool.query(
      `CREATE INDEX IF NOT EXISTS message_archive_chain_seen ON message_archive (chain_id, first_seen_at)`,
    )
    await pool.query(`CREATE INDEX IF NOT EXISTS message_archive_category_idx ON message_archive (category)`)
    // Every category read ORs `category` with `category_text`; without this second index that OR
    // falls back to a full table scan whenever a day has few or no rows.
    await pool.query(
      `CREATE INDEX IF NOT EXISTS message_archive_category_text_idx ON message_archive (category_text)`,
    )
  }

  const record = async (message: RPCMessage, chainId: number): Promise<void> => {
    await pool.query(
      `INSERT INTO message_archive
        (hash, chain_id, category, category_text, data, data_text, block_number, block_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (hash, chain_id) DO NOTHING`,
      [
        message.hash,
        chainId,
        message.category,
        tryDecodeText(message.category),
        message.data,
        tryDecodeText(message.data),
        BigInt(message.blockNumber).toString(),
        message.blockHash,
      ],
    )
  }

  const prune = async (): Promise<void> => {
    await pool.query(`DELETE FROM message_archive WHERE first_seen_at < now() - INTERVAL '${retentionDays} days'`)
  }

  const query = async (filter: ArchiveQuery): Promise<ArchivedMessage[]> => {
    const { where, params } = toWhere(filter)
    // limit/offset are interpolated, so coerce to bounded integers (never user SQL).
    const { limit, offset } = pageBounds(filter)
    const { rows } = await pool.query(
      `SELECT hash, chain_id, category, category_text, data, data_text, block_number, block_hash, first_seen_at FROM message_archive ${where} ORDER BY first_seen_at DESC LIMIT ${limit} OFFSET ${offset}`,
      params,
    )
    return rows as ArchivedMessage[]
  }

  const count = async (filter: ArchiveQuery): Promise<number> => {
    const { where, params } = toWhere(filter)
    const { rows } = await pool.query(`SELECT count(*)::int AS count FROM message_archive ${where}`, params)
    return (rows[0] as { count: number }).count
  }

  return { migrate, record, prune, query, count }
}
