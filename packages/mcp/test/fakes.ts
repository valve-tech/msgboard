import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { McpServer } from '@modelcontextprotocol/server'
import type { ArchivedMessage, ArchiveQuery } from '@msgboard/history/client'
import { MsgBoardClient, type Provider, type RPCMessage } from '@msgboard/sdk'
import { stringToHex, type Hex } from 'viem'
import type { Board } from '../src/boards.js'
import { registerMsgboardTools, type ToolOptions } from '../src/tools.js'

export const hashOf = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`

export const message = (n: number, text: string, category = 'lobby') =>
  ({
    version: '0x1',
    blockHash: hashOf(1),
    blockNumber: `0x${n.toString(16)}`,
    category: stringToHex(category, { size: 32 }),
    data: stringToHex(text),
    nonce: '0x0',
    workMultiplier: '0x1',
    workDivisor: '0xf4240',
    hash: hashOf(n),
  }) as unknown as RPCMessage

export const archived = (n: number, text: string): ArchivedMessage =>
  ({
    hash: hashOf(n),
    chain_id: 1,
    category: stringToHex('lobby', { size: 32 }),
    category_text: 'lobby',
    data: stringToHex(text),
    data_text: text,
    block_number: String(n),
    block_hash: hashOf(1),
    first_seen_at: '2026-12-01T00:00:00Z',
  }) as unknown as ArchivedMessage

type FakeOptions = { chainId?: number; held?: RPCMessage[]; down?: string; history?: ArchivedMessage[] }
type CallOptions = { signal?: AbortSignal }

/** A board whose node holds `held`. Posts land in `posted`, and archive filters in `queries`. */
export const fakeBoard = (name: string, { chainId = 1, held = [], down, history }: FakeOptions = {}) => {
  const posted: Hex[] = []
  const queries: ArchiveQuery[] = []
  const state = { down }
  const answers: Record<string, (params: any[]) => unknown> = {
    eth_chainId: () => `0x${chainId.toString(16)}`,
    eth_getBlockByNumber: () => ({ hash: hashOf(1), number: '0x1' }),
    msgboard_status: () => ({ enabled: true, count: '0x2', size: '0x10', workMultiplier: '0x1', workDivisor: '0xf4240' }),
    msgboard_categories: () => [...new Set(held.map(({ category }) => category))],
    msgboard_contentPage: ([filter]) => {
      const wanted = held.filter(({ category }) => !filter?.category || category === filter.category)
      return { content: Object.groupBy(wanted, ({ category }) => category), next: null }
    },
    msgboard_getMessage: ([hash]) => held.find((candidate) => candidate.hash === hash) ?? null,
    msgboard_addMessage: ([rlp]) => {
      posted.push(rlp)
      return hashOf(99)
    },
  }
  const provider = {
    request: async ({ method, params }: { method: string; params: unknown[] }) => {
      if (state.down) throw new Error(state.down)
      const answer = answers[method]
      if (!answer) throw new Error(`the method ${method} does not exist/is not available`)
      return answer(params)
    },
  } as unknown as Provider
  const board: Board = {
    name,
    chainId,
    client: new MsgBoardClient(provider),
    archive: history && {
      query: async (filter) => {
        queries.push(filter)
        return history.filter(({ hash }) => !filter.hash || hash === filter.hash).slice(0, filter.limit)
      },
      count: async (filter) => {
        queries.push(filter)
        return history.length
      },
    },
  }
  return { board, held, posted, queries, state }
}

/** Runs the tools behind a real MCP client and server, joined in memory. */
export const connect = async (options: ToolOptions) => {
  const server = new McpServer({ name: 'test', version: '0' })
  registerMsgboardTools(server, options)
  const client = new Client({ name: 'test', version: '0' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await server.connect(right)
  await client.connect(left)
  return {
    names: async () => (await client.listTools()).tools.map(({ name }) => name),
    call: async (name: string, args: Record<string, unknown> = {}, options: CallOptions = {}) => {
      const result = await client.callTool({ name, arguments: args }, options)
      const text = (result.content as { text: string }[])[0]!.text
      return { isError: result.isError === true, text, value: result.isError ? undefined : JSON.parse(text) }
    },
  }
}
