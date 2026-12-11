/**
 * Keyset paging for msgboard_contentPage.
 *
 * Each paged method answers with `next`: the last key of the page, or null
 * at the end. Pass `next` back unchanged as `after`. This is the Stripe
 * `starting_after`, GraphQL Relay `endCursor` and NEAR `last_key` style.
 * Stop only when `next` is null. A short page, or an empty one, is not the
 * end: the node can cut a page early.
 */

/** A walk that passes this many pages is broken. A full board is 10,000 messages. */
export const MAX_PAGES = 100_000

/** One JSON-RPC call: a method and its params. */
export type RpcCall = (method: string, params: unknown[]) => Promise<unknown>
export type PageOptions = { maxPages?: number }

type ErrorLike = { code?: unknown; message?: unknown; cause?: unknown; error?: unknown }

/**
 * The error and up to four `cause` or `.error` links below it. viem wraps
 * the RPC error under `cause`; ethers puts it under `.error`.
 */
export const errorChain = (e: unknown): ErrorLike[] => {
  const out: ErrorLike[] = []
  let cur: unknown = e
  for (let i = 0; i < 5 && cur && typeof cur === 'object'; i += 1) {
    out.push(cur as ErrorLike)
    const link = cur as ErrorLike
    cur = link.cause ?? link.error
  }
  return out
}

/** True when the node does not have the method (-32601). */
export const isMethodNotFound = (e: unknown): boolean =>
  errorChain(e).some(
    (x) =>
      x.code === -32601 ||
      (typeof x.message === 'string' && /method not found|does not exist\/is not available/i.test(x.message)),
  )

/**
 * True when the node refuses the arguments. "too many arguments" and
 * "at most 0" are erigon-pulse's wording; "invalid.*param" is the wording
 * node-check's own fallback matched before this module replaced it.
 */
export const isArgCountError = (e: unknown): boolean =>
  errorChain(e).some(
    (x) => typeof x.message === 'string' && /too many arguments|at most 0|invalid.*param/i.test(x.message),
  )

/**
 * Walk one keyset-paged method. The first request has no `after`. Each later
 * request carries the previous page's `next`, unchanged. Throws when `next`
 * does not move forward, so a broken node cannot loop the walk forever.
 */
export async function* keysetPages<P extends { next: string | null }>(
  call: RpcCall,
  method: string,
  request: Record<string, unknown>,
  opts: PageOptions = {},
): AsyncGenerator<P> {
  const maxPages = opts.maxPages ?? MAX_PAGES
  let after: string | undefined
  for (let pages = 0; pages < maxPages; pages += 1) {
    const page = (await call(method, [after === undefined ? request : { ...request, after }])) as P | null
    if (!page || typeof page !== 'object' || !('next' in page) || (page.next !== null && typeof page.next !== 'string')) {
      throw new Error(`${method}: the answer has no "next" field, so it is not a keyset page`)
    }
    yield page
    if (page.next === null) return
    if (after !== undefined && page.next.toLowerCase() <= after.toLowerCase()) {
      throw new Error(`${method}: "next" ${page.next} did not move past "after" ${after}`)
    }
    after = page.next
  }
  throw new Error(`${method}: the walk passed ${maxPages} pages and "next" is still not null`)
}
