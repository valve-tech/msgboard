import { useMemo } from 'react'
import { Icon } from '@iconify/react'
import { hexToString, type Hex } from 'viem'
import type { Content } from '@msgboard/sdk'
import { useChainStore, selectName } from '../stores/chain'
import { isPrintable, resolveCategoryValue, stripPadding } from '../lib/tree-format'

const BUCKETS = 12
const LATEST = 20

const short = (hex: string) => (hex.length > 18 ? `${hex.slice(0, 10)}…${hex.slice(-6)}` : hex)

const decode = (hex: Hex): string => {
  try {
    return hexToString(hex)
  } catch {
    return ''
  }
}

/** A readable category name, or the short hash when the category is a hash. */
export const categoryLabel = (category: Hex): string => short(resolveCategoryValue(category, decode(category), true))

/** The message text when it is printable, else the short message hash. */
const preview = (data: Hex, hash: Hex): string => {
  const text = stripPadding(decode(data))
  return isPrintable(text) ? (text.length > 140 ? `${text.slice(0, 140)}…` : text) : short(hash)
}

/** Board totals, per-category counts, the newest posts, and post counts per block range. */
export function boardActivity(content: Content, latestBlock: bigint | null) {
  const posts = Object.entries(content).flatMap(([category, msgs]) =>
    msgs.map((m) => ({
      category: category as Hex,
      hash: m.hash,
      data: m.data,
      block: BigInt(m.blockNumber),
    })),
  )
  posts.sort((a, b) => (b.block > a.block ? 1 : b.block < a.block ? -1 : 0))
  const categories = Object.entries(content)
    .map(([category, msgs]) => ({
      category: category as Hex,
      count: msgs.length,
    }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count)

  // Split the span from the oldest post to the head into equal block ranges, oldest first.
  const buckets: { from: bigint; to: bigint; count: number }[] = []
  if (posts.length) {
    const head = latestBlock && latestBlock > posts[0].block ? latestBlock : posts[0].block
    const oldest = posts[posts.length - 1].block
    const size = (head - oldest) / BigInt(BUCKETS) + 1n
    for (let i = 0; i < BUCKETS; i++) {
      const from = oldest + size * BigInt(i)
      buckets.push({ from, to: from + size - 1n < head ? from + size - 1n : head, count: 0 })
    }
    for (const p of posts) buckets[Number((p.block - oldest) / size)].count++
  }
  return {
    total: posts.length,
    categories,
    latest: posts.slice(0, LATEST),
    buckets,
  }
}

export function Activity() {
  const content = useChainStore((s) => s.content)
  const latestBlock = useChainStore((s) => s.latestBlockNumber)
  const loading = useChainStore((s) => s.loading)
  const chainName = useChainStore((s) => selectName(s))
  const { total, categories, latest, buckets } = useMemo(
    () => boardActivity(content ?? {}, latestBlock),
    [content, latestBlock],
  )
  const peak = Math.max(1, ...buckets.map((b) => b.count))

  if (!content) {
    return (
      <p className="p-2 text-sm text-gray-500 dark:text-gray-400">
        {loading ? 'Reading the board…' : 'No board data for this chain yet.'}
      </p>
    )
  }

  const panel = 'flex flex-col gap-2 bg-white p-2 ring-1 ring-gray-300 sm:p-4 dark:bg-gray-950 dark:ring-gray-600'
  const heading = 'flex items-center gap-2 text-sm font-semibold text-gray-800 dark:text-gray-100'

  return (
    <div className="flex w-full flex-col gap-2">
      <div className={panel}>
        <h3 className={heading}>
          <Icon icon="mdi:chart-bar" className="size-4 shrink-0 text-indigo-500" />
          On the board now · {chainName ?? 'unknown chain'}
        </h3>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600 dark:text-gray-300">
          <span>
            <span className="font-mono tabular-nums text-lg font-semibold text-gray-900 dark:text-white">{total}</span>{' '}
            messages
          </span>
          <span>
            <span className="font-mono tabular-nums text-lg font-semibold text-gray-900 dark:text-white">
              {categories.length}
            </span>{' '}
            categories
          </span>
          {latestBlock !== null && (
            <span>
              head block <span className="font-mono tabular-nums">{latestBlock.toString()}</span>
            </span>
          )}
        </div>
        {buckets.length > 0 && (
          <div className="flex flex-col gap-1">
            <div className="flex h-16 items-end gap-px" aria-label="messages per block range">
              {buckets.map((b) => (
                <div
                  key={b.from.toString()}
                  title={`blocks ${b.from}–${b.to}: ${b.count}`}
                  className="flex-1 bg-indigo-500"
                  style={{
                    height: `${(b.count / peak) * 100}%`,
                    minHeight: b.count ? 2 : 0,
                  }}
                />
              ))}
            </div>
            <div className="flex justify-between text-[11px] text-gray-500 dark:text-gray-400">
              <span className="font-mono tabular-nums">block {buckets[0].from.toString()}</span>
              <span className="font-mono tabular-nums">block {buckets[buckets.length - 1].to.toString()}</span>
            </div>
          </div>
        )}
      </div>

      <div className={panel}>
        <h3 className={heading}>By category</h3>
        <ul className="flex flex-col gap-1 text-sm">
          {categories.map((c) => (
            <li key={c.category} className="flex items-baseline justify-between gap-2">
              <span className="font-mono break-all text-gray-700 dark:text-gray-200">{categoryLabel(c.category)}</span>
              <span className="font-mono tabular-nums text-gray-900 dark:text-white">{c.count}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className={panel}>
        <h3 className={heading}>Latest posts</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-[11px] text-gray-500 uppercase dark:text-gray-400">
              <tr>
                <th className="py-1 pr-2 font-medium">Block</th>
                <th className="py-1 pr-2 font-medium">Age</th>
                <th className="py-1 pr-2 font-medium">Category</th>
                <th className="py-1 font-medium">Message</th>
              </tr>
            </thead>
            <tbody className="text-gray-700 dark:text-gray-200">
              {latest.map((p) => (
                <tr key={p.hash} className="align-top">
                  <td className="tabular-nums py-1 pr-2 font-mono">{p.block.toString()}</td>
                  <td className="tabular-nums py-1 pr-2 font-mono whitespace-nowrap">
                    {latestBlock !== null && latestBlock >= p.block ? `${latestBlock - p.block} blocks ago` : '—'}
                  </td>
                  <td className="py-1 pr-2 font-mono break-all">{categoryLabel(p.category)}</td>
                  <td className="py-1 break-all">{preview(p.data, p.hash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
