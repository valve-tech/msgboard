import { createArchiveClient, type ArchiveCounter, type ArchiveReader } from '@msgboard/history/client'
import { MsgBoardClient, type Provider, type RPCMessage } from '@msgboard/sdk'
import { MsgBoardWsClient } from '@msgboard/sdk/ws'
import { createPublicClient, fallback, http, type Hex } from 'viem'

/** Opens a live feed and resolves to a function that closes it. Rejects when the board cannot push. */
export type Subscribe = (
  handler: (message: RPCMessage) => void,
  category?: Hex,
) => Promise<() => Promise<void>>

/**
 * One board the tools can reach. The name identifies it, not the chain: two nodes on one chain can
 * hold different messages, so each can be its own board.
 */
export type Board = {
  name: string
  chainId: number
  client: MsgBoardClient
  /** History for this board's chain. Leave it out and the archive tools skip the board. */
  archive?: ArchiveReader & ArchiveCounter
  /** Live messages. Leave it out and listeners poll this board. */
  subscribe?: Subscribe
}

export type BoardOptions = {
  name: string
  chainId: number
  /** Interchangeable RPC endpoints for the same board, in order of preference. */
  endpoints: string[]
  archive?: Board['archive']
}

const FEED_TIMEOUT_MS = 10_000

const openFeed = async (endpoint: string, ...[handler, category]: Parameters<Subscribe>) => {
  const socket = new MsgBoardWsClient(endpoint.replace(/^http/, 'ws'))
  let timer: NodeJS.Timeout | undefined
  // A gateway can accept the socket and never answer the subscribe.
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the live feed did not answer')), FEED_TIMEOUT_MS)
  })
  try {
    await Promise.race([socket.subscribeMessages(handler, category && { category }), timeout])
  } catch (error) {
    await socket.close()
    throw error
  } finally {
    clearTimeout(timer)
  }
  return () => socket.close()
}

/** Builds a board from RPC endpoints. When one endpoint fails, the next one answers. */
export const createBoard = ({ name, chainId, endpoints, archive }: BoardOptions): Board => ({
  name,
  chainId,
  archive,
  client: new MsgBoardClient(
    createPublicClient({
      transport: fallback(endpoints.map((url) => http(url, { retryCount: 1, timeout: 10_000 }))),
    }) as unknown as Provider,
  ),
  subscribe: async (...feed) => {
    let failure: unknown = new Error('no endpoint')
    for (const endpoint of endpoints) {
      try {
        return await openFeed(endpoint, ...feed)
      } catch (error) {
        failure = error
      }
    }
    throw failure
  },
})

const VALVE_CHAINS = { pulsechain: 369, 'pulsechain-v4': 943, ethereum: 1, sepolia: 11155111 }

/**
 * Every board valve.city serves, with the public archive. The default key is the public demo key,
 * which has a low shared limit.
 */
export const valveBoards = ({ key = 'vk_demo' }: { key?: string } = {}): Board[] =>
  Object.entries(VALVE_CHAINS).map(([name, chainId]) =>
    createBoard({
      name,
      chainId,
      endpoints: [`https://one.valve.city/rpc/${key}/evm/${chainId}`],
      archive: createArchiveClient(),
    }),
  )
