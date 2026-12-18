import type { RPCMessage } from '@msgboard/sdk'
import type { Hex } from 'viem'
import type { Board } from './boards.js'
import { describeError } from './format.js'

/** How long a quiet wait goes before it reads the board again. */
const LIVE_RECHECK_MS = 15_000
const POLL_MS = 5_000
const MAX_LISTENERS = 20
const MAX_BATCH = 50

type Listener = {
  board: Board
  /** Hashes already handed over, or on the board before the listener started. */
  seen: Set<string>
  waiting: Map<string, RPCMessage>
  wake: () => void
  refresh: () => Promise<void>
  close: () => Promise<void>
  /** Why the board is polled and not pushing, or undefined when the live feed is open. */
  pollingBecause?: string
}

const readAll = async (board: Board, category?: Hex): Promise<RPCMessage[]> =>
  Object.values(await board.client.contentAll(category ? { category } : {})).flat()

/**
 * Standing listeners for an agent, which can only ask and cannot be called back. The live feed wakes
 * a waiting read. A read with nothing queued also checks the board itself, because a socket that a
 * gateway closes can miss a message before it reconnects.
 */
export const createListeners = () => {
  const listeners = new Map<string, Listener>()
  let nextId = 1

  const find = (id: string): Listener => {
    const listener = listeners.get(id)
    if (!listener) throw new Error(`No listener ${id}. Start one with start_listener.`)
    return listener
  }

  const start = async (board: Board, category?: Hex) => {
    if (listeners.size >= MAX_LISTENERS) throw new Error(`At most ${MAX_LISTENERS} listeners. Stop one first.`)
    const listener: Listener = {
      board,
      seen: new Set(),
      waiting: new Map(),
      wake: () => {},
      refresh: async () => (await readAll(board, category)).forEach(receive),
      close: async () => {},
    }
    const receive = (message: RPCMessage) => {
      if (listener.seen.has(message.hash)) return
      listener.waiting.set(message.hash, message)
      listener.wake()
    }
    // Read before subscribing: a message that lands in between is then new, not lost.
    for (const { hash } of await readAll(board, category)) listener.seen.add(hash)
    try {
      if (!board.subscribe) throw new Error('this board has no live feed')
      listener.close = await board.subscribe(receive, category)
    } catch (error) {
      listener.pollingBecause = describeError(error)
    }
    const id = `listener-${nextId++}`
    listeners.set(id, listener)
    return { id, live: !listener.pollingBecause, pollingBecause: listener.pollingBecause }
  }

  const read = async (id: string, waitMs: number, signal: AbortSignal) => {
    const listener = find(id)
    const deadline = Date.now() + waitMs
    let warning: string | undefined
    const refresh = async () => {
      warning = await listener.refresh().then(() => undefined, describeError)
    }
    signal.addEventListener('abort', () => listener.wake(), { once: true })
    if (listener.waiting.size === 0) await refresh()
    while (listener.waiting.size === 0 && Date.now() < deadline && listeners.has(id) && !signal.aborted) {
      const pause = Math.min(deadline - Date.now(), listener.pollingBecause ? POLL_MS : LIVE_RECHECK_MS)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pause)
        listener.wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      if (listener.waiting.size === 0 && !signal.aborted) await refresh()
    }
    // Nobody receives the reply to a cancelled read, so its messages stay queued for the next one.
    signal.throwIfAborted()
    const messages = [...listener.waiting.values()].slice(0, MAX_BATCH)
    for (const { hash } of messages) {
      listener.waiting.delete(hash)
      listener.seen.add(hash)
    }
    return { board: listener.board, messages, remaining: listener.waiting.size, warning }
  }

  const stop = async (id: string) => {
    const listener = find(id)
    listeners.delete(id)
    listener.wake()
    await listener.close()
  }

  return { start, read, stop }
}
