import { describe, expect, it } from 'vitest'
import { loadOptions } from '../src/config.js'

const load = (config: unknown) =>
  loadOptions({ MSGBOARD_CONFIG: 'boards.json' }, () => (typeof config === 'string' ? config : JSON.stringify(config)))

describe('loadOptions', () => {
  it('defaults to the four valve.city boards with history, and no listeners', () => {
    const { boards, listeners } = loadOptions({})
    expect(boards.map(({ name, chainId }) => [name, chainId])).toEqual([
      ['pulsechain', 369],
      ['pulsechain-v4', 943],
      ['ethereum', 1],
      ['sepolia', 11155111],
    ])
    expect(boards.every(({ archive }) => archive)).toBe(true)
    expect(listeners).toBe(false)
    expect(loadOptions({ MSGBOARD_LISTENERS: 'on' }).listeners).toBe(true)
  })

  it('replaces the boards from a file, with an archive only where one is asked for', () => {
    const endpoints = ['http://localhost:8545', 'https://backup.example']
    const { boards, listeners } = load({
      boards: [
        { name: 'mine', chainId: 943, endpoints },
        { name: 'theirs', chainId: 943, endpoints, archive: true },
      ],
      listeners: true,
    })
    expect(boards.map(({ name, archive }) => [name, archive !== undefined])).toEqual([
      ['mine', false],
      ['theirs', true],
    ])
    expect(listeners).toBe(true)
  })

  it('names the bad field and never shows an endpoint', () => {
    const bad = { boards: [{ name: 'a', chainId: 1, endpoints: ['ftp://rpc.example/PRIVATE-PART'] }] }
    expect(() => load(bad)).toThrow('MSGBOARD_CONFIG has a problem at: boards.0.endpoints.0')
    expect(() => load('{"endpoints": "https://rpc.example/PRIVATE-PART"')).toThrow(/^MSGBOARD_CONFIG is not valid JSON$/)
  })
})
