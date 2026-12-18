import type { McpServer, ServerContext } from '@modelcontextprotocol/server'
import type { ArchiveQuery } from '@msgboard/history/client'
import { categoryHash, difficulty, MsgBoardClient } from '@msgboard/sdk'
import { size, stringToHex, type Hex } from 'viem'
import * as z from 'zod/v4'
import type { Board } from './boards.js'
import { decodeText, describeError, fromArchive, fromNode, toCategory, UNTRUSTED } from './format.js'
import { createListeners } from './listeners.js'
import { stampInWorker } from './stamper.js'

export type ToolOptions = {
  /** The boards the tools can reach. Names must be unique. */
  boards: Board[]
  /** Adds the listener tools. Off by default: a listener holds a socket open. */
  listeners?: boolean
}

const WEEK_MS = 7 * 86_400_000
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const FULL_TEXT = 20_000
/** About 4 minutes of work at 9,000 hashes per second, which is what one laptop core does. */
const MAX_EXPECTED_HASHES = 2_000_000n

const readOnly = { readOnlyHint: true, openWorldHint: true }

const reply = (value: unknown, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }],
  isError,
})

/** Turns a thrown error into a result the agent can read, without any endpoint in it. */
const guard =
  <T>(run: (args: T, signal: AbortSignal) => Promise<ReturnType<typeof reply>>) =>
  async (args: T, context: ServerContext) => {
    try {
      return await run(args, context.mcpReq.signal)
    } catch (error) {
      return reply({ error: describeError(error) }, true)
    }
  }

const chainOf = async (client: Board['client']): Promise<number> =>
  Number(await client.request<Hex, []>({ method: 'eth_chainId', params: [] }))

/** Asks every board at once. One board that fails never hides the answers of the others. */
const askAll = async <B extends Board, T>(boards: B[], ask: (board: B) => Promise<T>) => {
  const settled = await Promise.allSettled(boards.map(ask))
  const answers: T[] = []
  const failures: { board: string; error: string }[] = []
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') answers.push(result.value)
    else failures.push({ board: boards[index]!.name, error: describeError(result.reason) })
  })
  return { answers, failed: failures.length > 0 ? { failures } : {}, allFailed: answers.length === 0 }
}

/** Registers the msgboard tools on any MCP server. Archive tools appear only when a board has an archive. */
export const registerMsgboardTools = (server: McpServer, { boards, listeners = false }: ToolOptions): void => {
  const names = boards.map(({ name }) => name)
  if (boards.length === 0) throw new Error('msgboard needs at least one board')
  if (new Set(names).size !== names.length) throw new Error('each board needs its own name')

  const list = names.join(', ')
  const anyBoard = z.string().optional().describe(`One board: ${list}. Leave it out to ask every board.`)
  const oneBoard = z.string().optional().describe(`The board: ${list}. Required when there is more than one.`)
  const category = z.string().min(1).describe('A category name of up to 32 bytes, or its bytes32 hex value.')
  const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'a message hash is 0x and 64 hex characters')
  const limit = z.number().int().min(1).max(100).default(20)

  const find = (name: string): Board => {
    const board = boards.find((candidate) => candidate.name === name)
    if (!board) throw new Error(`No board named "${name}". Boards: ${list}.`)
    return board
  }
  const select = (name?: string): Board[] => (name === undefined ? boards : [find(name)])
  const selectOne = (name?: string): Board => {
    if (name !== undefined) return find(name)
    if (boards.length > 1) throw new Error(`Name one board: ${list}.`)
    return boards[0]!
  }

  server.registerTool(
    'list_boards',
    {
      title: 'List boards',
      description: 'Lists the boards you can use, their chains, and which ones have an archive.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      reply({ boards: boards.map(({ name, chainId, archive }) => ({ name, chainId, archive: archive !== undefined })) }),
  )

  server.registerTool(
    'board_status',
    {
      title: 'Board status',
      description: 'Shows whether a board is on, how many messages it holds, and what a post costs in work.',
      inputSchema: z.object({ board: anyBoard }),
      annotations: readOnly,
    },
    guard(async ({ board }) => {
      const { answers, failed, allFailed } = await askAll(select(board), async ({ name, chainId, client }) => {
        const [status, nodeChain] = await Promise.all([
          client.status(),
          chainOf(client),
        ])
        return {
          board: name,
          chainId,
          ...(nodeChain === chainId ? {} : { warning: `the node is on chain ${nodeChain}` }),
          enabled: status.enabled,
          messages: Number(status.count),
          bytes: Number(status.size),
          workMultiplier: Number(status.workMultiplier),
          workDivisor: Number(status.workDivisor),
        }
      })
      return reply({ boards: answers, ...failed }, allFailed)
    }),
  )

  server.registerTool(
    'list_categories',
    {
      title: 'List categories',
      description: 'Lists the categories that have messages on a board now. Names that are not text appear as hex.',
      inputSchema: z.object({ board: anyBoard }),
      annotations: readOnly,
    },
    guard(async ({ board }) => {
      const { answers, failed, allFailed } = await askAll(select(board), async ({ name, client }) => ({
        board: name,
        categories: (await client.categories()).map((value) => decodeText(value) ?? value),
      }))
      return reply({ note: UNTRUSTED, boards: answers, ...failed }, allFailed)
    }),
  )

  server.registerTool(
    'read_board',
    {
      title: 'Read live messages',
      description:
        'Reads the messages on a board now, newest first. A board keeps about 120 blocks. For older messages use search_archive.',
      inputSchema: z.object({ board: anyBoard, category: category.optional(), limit }),
      annotations: readOnly,
    },
    guard(async (args) => {
      const filter = args.category === undefined ? {} : { category: toCategory(args.category) }
      const { answers, failed, allFailed } = await askAll(select(args.board), async (board) => {
        const messages = Object.values(await board.client.contentAll(filter)).flat()
        messages.sort((a, b) => Number(b.blockNumber) - Number(a.blockNumber))
        return {
          board: board.name,
          total: messages.length,
          messages: messages.slice(0, args.limit).map((message) => fromNode(board, message)),
        }
      })
      return reply({ note: UNTRUSTED, boards: answers, ...failed }, allFailed)
    }),
  )

  server.registerTool(
    'get_message',
    {
      title: 'Get one message',
      description: 'Finds one message by its hash. Asks the node first, and then the archive.',
      inputSchema: z.object({ hash, board: anyBoard }),
      annotations: readOnly,
    },
    guard(async (args) => {
      const full = { limit: FULL_TEXT }
      const { answers, failed, allFailed } = await askAll(select(args.board), async (board) => {
        const [live] = await Promise.allSettled([board.client.getMessage(args.hash.toLowerCase() as Hex)])
        if (live.status === 'fulfilled' && live.value) return [fromNode(board, live.value, full)]
        const rows = (await board.archive?.query({ hash: args.hash, chainId: board.chainId, limit: 1 })) ?? []
        // A node that failed may still hold the message, so "not found" would be a guess.
        if (rows.length === 0 && live.status === 'rejected') throw live.reason
        return rows.map((row) => fromArchive(board, row, full))
      })
      const found = answers.flat()
      return reply({ note: UNTRUSTED, found: found.length > 0, messages: found, ...failed }, allFailed)
    }),
  )

  server.registerTool(
    'estimate_work',
    {
      title: 'Estimate the work of a post',
      description: 'Shows how many hashes a post needs on average. Longer text needs more work. Nothing is posted.',
      inputSchema: z.object({ board: anyBoard, text: z.string() }),
      annotations: readOnly,
    },
    guard(async (args) => {
      const bytes = size(stringToHex(args.text))
      const { answers, failed, allFailed } = await askAll(select(args.board), async ({ name, client }) => {
        const { workMultiplier, workDivisor } = await client.status()
        const factors = { workMultiplier: BigInt(workMultiplier), workDivisor: BigInt(workDivisor) }
        return { board: name, bytes, expectedHashes: Number(difficulty(factors, bytes)) }
      })
      return reply({ boards: answers, ...failed }, allFailed)
    }),
  )

  server.registerTool(
    'post_message',
    {
      title: 'Post a message',
      description:
        'Posts public text to one board. Anyone can read it, it cannot be deleted, and the public archive may keep it. This computer does the proof of work: about 20 seconds for a short post, and sometimes more than a minute. No wallet, gas, or key is used.',
      inputSchema: z.object({ board: oneBoard, category, text: z.string().min(1) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    guard(async (args, signal) => {
      const { name, chainId, client } = selectOne(args.board)
      const bytes32 = toCategory(args.category)
      // As hex, so text that happens to start with 0x is posted as text.
      const data = stringToHex(args.text)
      const [{ workMultiplier, workDivisor }, nodeChain] = await Promise.all([client.status(), chainOf(client)])
      if (nodeChain !== chainId) {
        throw new Error(`Not posted: ${name} is set to chain ${chainId}, but its node is on chain ${nodeChain}.`)
      }
      const difficultyFactors = { workMultiplier: BigInt(workMultiplier), workDivisor: BigInt(workDivisor) }
      const expected = difficulty(difficultyFactors, size(data))
      if (expected > MAX_EXPECTED_HASHES) {
        throw new Error(`Not posted: this text needs ${expected} hashes, and the limit is ${MAX_EXPECTED_HASHES}. Shorten it.`)
      }
      signal.throwIfAborted()
      // Its own client, so that cancelling this post does not stop another one on the same board.
      const worker = new MsgBoardClient(client, { difficultyFactors, stamper: stampInWorker(signal) })
      signal.addEventListener('abort', () => worker.cancel(), { once: true })
      const { message, stats } = await worker.grind(bytes32, data)
      signal.throwIfAborted()
      const posted = await client.addMessage(message).catch(async (error: unknown) => {
        // An endpoint can accept the message and then fail to answer, and the retry is a duplicate.
        if (await client.getMessage(message.hash).catch(() => null)) return message.hash
        throw error
      })
      return reply({ board: name, hash: posted, category: args.category, workMs: Math.round(stats.duration) })
    }),
  )

  server.registerTool(
    'encode_category',
    {
      title: 'Encode a category',
      description:
        'Converts a category name to the bytes32 value on the board, or a bytes32 value to its name. Also gives the keccak256 form, which the SDK uses for a plain string.',
      inputSchema: z.object({ category }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard(async (args) => {
      const bytes32 = toCategory(args.category)
      const name = decodeText(bytes32)
      return reply({ name, bytes32, ...(name === null ? {} : { keccak256: categoryHash(name) }) })
    }),
  )

  if (boards.some(({ archive }) => archive)) registerArchiveTools(server, { select, anyBoard, category, limit })
  if (listeners) registerListenerTools(server, { selectOne, oneBoard, category })
}

type ArchiveToolContext = {
  select: (name?: string) => Board[]
  anyBoard: z.ZodOptional<z.ZodString>
  category: z.ZodString
  limit: z.ZodDefault<z.ZodNumber>
}

const registerArchiveTools = (server: McpServer, { select, anyBoard, category, limit }: ArchiveToolContext): void => {
  const time = z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'use an ISO date, such as 2026-12-01')
  const filters = {
    board: anyBoard,
    category: category.optional(),
    contains: z.string().min(1).optional().describe('Text inside the message. Ignores case. Never finds a message that has a line break or a tab.'),
    since: time.optional().describe('Earliest time. With contains, the default is 7 days before until.'),
    until: time.optional().describe('Latest time. A date with no time includes that whole day, in UTC.'),
  }
  type Filters = z.infer<z.ZodObject<typeof filters>>

  /** A text match scans rows, so it never runs over the whole archive unless the agent gives a date. */
  const toQuery = (args: Filters): ArchiveQuery => {
    const until = args.until ? new Date(args.until) : undefined
    if (until && DATE_ONLY.test(args.until!)) until.setUTCHours(23, 59, 59, 999)
    const weekBefore = new Date((until?.getTime() ?? Date.now()) - WEEK_MS)
    return {
      category: args.category === undefined ? undefined : toCategory(args.category),
      contains: args.contains,
      since: args.since ? new Date(args.since) : args.contains ? weekBefore : undefined,
      until,
    }
  }

  const withArchive = (name?: string) => {
    const chosen = select(name).flatMap((board) => (board.archive ? [{ ...board, archive: board.archive }] : []))
    if (chosen.length === 0) throw new Error(`The board "${name}" has no archive.`)
    return chosen
  }

  server.registerTool(
    'search_archive',
    {
      title: 'Search old messages',
      description:
        'Searches messages that have left the board, newest first. Archive results come from a server and cannot be checked against their proof of work.',
      inputSchema: z.object({ ...filters, limit, offset: z.number().int().min(0).default(0) }),
      annotations: readOnly,
    },
    guard(async (args) => {
      const query = toQuery(args)
      const { answers, failed, allFailed } = await askAll(withArchive(args.board), async (board) => {
        // One extra row shows whether there is another page.
        const page = { chainId: board.chainId, limit: args.limit + 1, offset: args.offset }
        const rows = await board.archive.query({ ...query, ...page })
        return {
          board: board.name,
          more: rows.length > args.limit,
          messages: rows.slice(0, args.limit).map((row) => fromArchive(board, row)),
        }
      })
      return reply({ note: UNTRUSTED, since: query.since, boards: answers, ...failed }, allFailed)
    }),
  )

  server.registerTool(
    'count_archive',
    {
      title: 'Count old messages',
      description: 'Counts archived messages that match, without reading them. Use it for totals and trends.',
      inputSchema: z.object(filters),
      annotations: readOnly,
    },
    guard(async (args) => {
      const query = toQuery(args)
      const { answers, failed, allFailed } = await askAll(withArchive(args.board), async (board) => ({
        board: board.name,
        count: await board.archive.count({ ...query, chainId: board.chainId }),
      }))
      return reply({ since: query.since, boards: answers, ...failed }, allFailed)
    }),
  )
}

type ListenerToolContext = {
  selectOne: (name?: string) => Board
  oneBoard: z.ZodOptional<z.ZodString>
  category: z.ZodString
}

const registerListenerTools = (server: McpServer, { selectOne, oneBoard, category }: ListenerToolContext): void => {
  const listeners = createListeners()
  const id = z.string().describe('The id that start_listener returned.')

  server.registerTool(
    'start_listener',
    {
      title: 'Start a listener',
      description: 'Starts to collect new messages from one board. Read them with read_listener.',
      inputSchema: z.object({ board: oneBoard, category: category.optional() }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async (args) => {
      const board = selectOne(args.board)
      const started = await listeners.start(board, args.category === undefined ? undefined : toCategory(args.category))
      return reply({ board: board.name, ...started })
    }),
  )

  server.registerTool(
    'read_listener',
    {
      title: 'Read new messages',
      description: 'Returns messages that arrived since the last read. Waits for one if there are none yet.',
      inputSchema: z.object({ id, waitSeconds: z.number().min(0).max(50).default(25) }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async (args, signal) => {
      const { board, messages, ...rest } = await listeners.read(args.id, args.waitSeconds * 1_000, signal)
      return reply({ note: UNTRUSTED, messages: messages.map((message) => fromNode(board, message)), ...rest })
    }),
  )

  server.registerTool(
    'stop_listener',
    {
      title: 'Stop a listener',
      description: 'Stops a listener and closes its connection.',
      inputSchema: z.object({ id }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard(async (args) => {
      await listeners.stop(args.id)
      return reply({ stopped: args.id })
    }),
  )
}
