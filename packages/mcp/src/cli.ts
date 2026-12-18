#!/usr/bin/env node
import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { loadOptions } from './config.js'
import { registerMsgboardTools } from './tools.js'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
const options = loadOptions(process.env)

serveStdio(() => {
  const server = new McpServer({ name: 'msgboard', version })
  registerMsgboardTools(server, options)
  return server
})

// An open listener socket would keep the process alive after its client has gone.
process.stdin.once('close', () => process.exit(0))
