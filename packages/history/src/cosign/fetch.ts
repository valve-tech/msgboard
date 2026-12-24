import { type Hex, keccak256 } from 'viem'
import {
  type BoardClient,
  type CosignAdapter,
  type SignatureRecord,
  decodeRecord,
} from '@msgboard/cosign'
import type { Archive } from '../archive.js'
import type { ResolvedCategory } from './categories.js'

/** A decoded, validated record plus provenance — the route's internal row. */
export type CosignRecordView = SignatureRecord & {
  /** The bytes32 category hash this record was fetched under. */
  category: Hex
  /** Optional human-readable category label (`namespace:scope:isoDay`). */
  category_text?: string
  /** Where the record was fetched from. */
  source: 'board' | 'archive'
}

export type FetchRecordsArgs = {
  categories: ResolvedCategory[]
  board: BoardClient
  /** The long-tail fallback; required only if the window reaches past `boardRetentionDays`. */
  archive?: Archive
  /** Days within this many of `now` are read from the board; older days from the archive. */
  boardRetentionDays: number
  /** Validation adapter; when omitted, every decodable record is kept (kind:"none"). */
  adapter?: CosignAdapter
  /** Injectable clock; defaults to now. */
  now?: Date
  /** Optional label builder for `category_text`. */
  categoryText?: (c: ResolvedCategory) => string
  /** Board chain. When set, archive reads keep only this chain (a category exists on every chain). */
  chainId?: number
}

const dayMs = 24 * 60 * 60 * 1000

/** One resolved category's raw `data` blobs, and whether they came from the board. */
export type CategoryDatas = { cat: ResolvedCategory; fromBoard: boolean; datas: Hex[] }

/**
 * Reads every category's raw `data` blobs at once: days within `boardRetentionDays` of `now`
 * from the board, older days from the archive. Results keep the order of `categories`, so
 * callers dedupe exactly as a one-by-one read would. Any source error rejects the whole read.
 * `label` names the caller in the missing-archive error.
 */
export const readCategoryDatas = (args: {
  categories: ResolvedCategory[]
  board: BoardClient
  archive?: Archive
  boardRetentionDays: number
  now: Date
  chainId?: number
  label: string
}): Promise<CategoryDatas[]> => {
  const { categories, board, archive, boardRetentionDays, now, chainId, label } = args
  const today = Math.floor(now.getTime() / dayMs)
  return Promise.all(
    categories.map(async (cat): Promise<CategoryDatas> => {
      const dayIndex = today - Math.floor(Date.parse(`${cat.isoDay}T00:00:00.000Z`) / dayMs)
      const fromBoard = dayIndex < boardRetentionDays
      if (fromBoard) {
        const content = await board.content({ category: cat.category })
        const datas = (content[cat.category] ?? []).map((m) => m.data).filter((d): d is Hex => Boolean(d))
        return { cat, fromBoard, datas }
      }
      if (!archive) throw new Error(`${label}: archive required for older day ${cat.isoDay} but none provided`)
      const rows = await archive.query({ category: cat.category, chainId, limit: 1000 })
      return { cat, fromBoard, datas: rows.map((r) => r.data).filter((d): d is Hex => Boolean(d)) as Hex[] }
    }),
  )
}

/**
 * Reads the resolved categories, splitting recent days (board) from older days (archive),
 * decodes each entry (skipping junk that `decodeRecord` throws on), validates via
 * `adapter.verify` (dropping `false`; dropping-with-reason on a throw), dedupes by
 * `keccak256(rawData)`, and tags provenance. Source errors PROPAGATE (the route fails the
 * request rather than returning a misleadingly-short window — the §9 statelessness trade).
 */
export const fetchRecords = async (args: FetchRecordsArgs): Promise<CosignRecordView[]> => {
  const {
    categories,
    board,
    archive,
    boardRetentionDays,
    adapter,
    now = new Date(),
    categoryText,
    chainId,
  } = args
  const seen = new Set<Hex>()
  const out: CosignRecordView[] = []
  const read = await readCategoryDatas({ categories, board, archive, boardRetentionDays, now, chainId, label: 'fetchRecords' })

  for (const { cat, fromBoard, datas } of read) {
    for (const data of datas) {
      const dedupeKey = keccak256(data)
      if (seen.has(dedupeKey)) continue

      let record: SignatureRecord
      try {
        record = decodeRecord(data)
      } catch {
        continue // undecodable junk under an open category — skip (expected; debug-level)
      }

      if (adapter) {
        let ok: boolean
        try {
          ok = await adapter.verify(record)
        } catch {
          continue // verify-errored (e.g. RPC failure / stubbed adapter) — drop with reason, do not crash
        }
        if (!ok) continue // invalid signature — drop
      }

      seen.add(dedupeKey)
      out.push({
        ...record,
        category: cat.category,
        category_text: categoryText?.(cat),
        source: fromBoard ? 'board' : 'archive',
      })
    }
  }

  return out
}
