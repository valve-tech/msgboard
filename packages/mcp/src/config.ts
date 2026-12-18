import { readFileSync } from 'node:fs'
import { createArchiveClient } from '@msgboard/history/client'
import * as z from 'zod/v4'
import { createBoard, valveBoards } from './boards.js'
import type { ToolOptions } from './tools.js'

const endpoint = z.url({ protocol: /^https?$/ })

const schema = z.strictObject({
  boards: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        chainId: z.number().int().positive(),
        endpoints: z.array(endpoint).min(1),
        /** true for the public archive, or the address of another one. */
        archive: z.union([z.boolean(), endpoint]).default(false),
      }),
    )
    .min(1)
    .optional(),
  listeners: z.boolean().optional(),
})

const toArchive = (archive: boolean | string) => {
  if (archive === false) return undefined
  return createArchiveClient(archive === true ? {} : { url: archive })
}

/** Parses a config file. Errors name the field and never quote the file, because endpoints hold API keys. */
const parse = (text: string): z.infer<typeof schema> => {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('MSGBOARD_CONFIG is not valid JSON')
  }
  const result = schema.safeParse(json)
  if (result.success) return result.data
  const fields = result.error.issues.map(({ path }) => path.join('.') || 'the top level')
  throw new Error(`MSGBOARD_CONFIG has a problem at: ${fields.join(', ')}`)
}

/**
 * Reads the settings for the command line server.
 * - `MSGBOARD_CONFIG`: path to a JSON file. Its `boards` replace the valve.city boards.
 * - `MSGBOARD_VALVE_KEY`: your own valve.city key, in place of the shared demo key.
 * - `MSGBOARD_LISTENERS`: `on` adds the listener tools.
 */
export const loadOptions = (
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): ToolOptions => {
  const config = env.MSGBOARD_CONFIG ? parse(readFile(env.MSGBOARD_CONFIG)) : {}
  return {
    boards:
      config.boards?.map(({ archive, ...board }) => createBoard({ ...board, archive: toArchive(archive) })) ??
      valveBoards({ key: env.MSGBOARD_VALVE_KEY || undefined }),
    listeners: config.listeners ?? env.MSGBOARD_LISTENERS === 'on',
  }
}
