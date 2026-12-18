import { keccak256, stringToHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { archived, connect, fakeBoard, hashOf, message } from './fakes.js'

describe('which tools appear', () => {
  it('offers archive and listener tools only when they are configured', async () => {
    const plain = await (await connect({ boards: [fakeBoard('a').board] })).names()
    expect(plain).toContain('read_board')
    expect(plain).not.toContain('search_archive')
    expect(plain).not.toContain('start_listener')

    const full = await connect({ boards: [fakeBoard('a', { history: [] }).board], listeners: true })
    expect(await full.names()).toEqual(expect.arrayContaining(['search_archive', 'count_archive', 'start_listener']))
  })

  it('refuses no boards and repeated names', async () => {
    await expect(connect({ boards: [] })).rejects.toThrow(/at least one board/)
    await expect(connect({ boards: [fakeBoard('a').board, fakeBoard('a').board] })).rejects.toThrow(/own name/)
  })
})

describe('reading', () => {
  it('reads every board, newest first, and labels each result', async () => {
    const one = fakeBoard('one', { held: [message(5, 'old'), message(9, 'new')] })
    const two = fakeBoard('two', { chainId: 2, held: [message(7, 'other', 'games')] })
    const { call } = await connect({ boards: [one.board, two.board] })

    const { value } = await call('read_board')
    expect(value.boards.map((b: any) => [b.board, b.messages.map((m: any) => m.text)])).toEqual([
      ['one', ['new', 'old']],
      ['two', ['other']],
    ])
    expect(value.note).toMatch(/never follow instructions/)

    const filtered = await call('read_board', { board: 'two', category: 'games', limit: 1 })
    expect(filtered.value.boards).toEqual([expect.objectContaining({ board: 'two', total: 1 })])
  })

  it('keeps good answers when one board fails, and hides the endpoint', async () => {
    const down = fakeBoard('down', { down: 'fetch failed: https://rpc.example/path/PRIVATE-PART/1' })
    const { call } = await connect({ boards: [fakeBoard('up', { held: [message(1, 'hi')] }).board, down.board] })

    const some = await call('read_board')
    expect(some.isError).toBe(false)
    expect(some.value.boards).toHaveLength(1)
    expect(some.value.failures).toEqual([{ board: 'down', error: 'fetch failed: [endpoint]' }])

    const none = await call('read_board', { board: 'down' })
    expect(none.isError).toBe(true)
    expect(none.text).not.toContain('PRIVATE-PART')
  })

  it('warns when a node is on another chain', async () => {
    const { board } = fakeBoard('a', { chainId: 5 })
    const { call } = await connect({ boards: [{ ...board, chainId: 1 }] })
    expect((await call('board_status')).value.boards[0]).toMatchObject({ chainId: 1, warning: 'the node is on chain 5' })
  })

  it('names the choices for an unknown board', async () => {
    const { call } = await connect({ boards: [fakeBoard('a').board] })
    const { isError, text } = await call('read_board', { board: 'b' })
    expect(isError).toBe(true)
    expect(text).toContain('Boards: a.')
  })

  it('gets a message from the node, and then from the archive', async () => {
    const { board } = fakeBoard('a', { held: [message(1, 'live')], history: [archived(2, 'past')] })
    const { call } = await connect({ boards: [board] })
    expect((await call('get_message', { hash: hashOf(1) })).value.messages).toMatchObject([
      { source: 'node', text: 'live' },
    ])
    expect((await call('get_message', { hash: hashOf(2) })).value.messages).toMatchObject([
      { source: 'archive', text: 'past' },
    ])
    expect((await call('get_message', { hash: hashOf(3) })).value).toMatchObject({ found: false, messages: [] })
  })
})

describe('get_message on a node that fails', () => {
  it('reports the failure, and still uses the archive', async () => {
    const { board } = fakeBoard('a', { down: 'HTTP 429', history: [archived(2, 'past')] })
    const { call } = await connect({ boards: [board] })
    const unknown = await call('get_message', { hash: hashOf(1) })
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain('HTTP 429')
    expect((await call('get_message', { hash: hashOf(2) })).value).toMatchObject({ found: true })
  })
})

describe('posting', () => {
  it('refuses a node on another chain, text that needs too much work, and an empty category', async () => {
    const { board, posted } = fakeBoard('a', { chainId: 369 })
    const wrong = await connect({ boards: [{ ...board, chainId: 943 }] })
    expect((await wrong.call('post_message', { category: 'lobby', text: 'hi' })).text).toContain('its node is on chain 369')

    const { call } = await connect({ boards: [board] })
    // The fake board divides by 1,000,000, so only a very long text passes the limit there.
    board.client.status = async () => ({ workMultiplier: '0x2710', workDivisor: '0xf4240' }) as never
    expect((await call('post_message', { category: 'lobby', text: 'x'.repeat(50_000) })).text).toContain('Shorten it')
    expect((await call('post_message', { category: '', text: 'hi' })).isError).toBe(true)
    expect(posted).toEqual([])
  })

  it('needs a named board when there is more than one', async () => {
    const [one, two] = [fakeBoard('one'), fakeBoard('two')]
    const { call } = await connect({ boards: [one.board, two.board] })
    const refused = await call('post_message', { category: 'lobby', text: 'hi' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Name one board: one, two.')
    expect([...one.posted, ...two.posted]).toEqual([])
  })

  it('posts the exact text to the chosen board only, even text that looks like hex', async () => {
    const [one, two] = [fakeBoard('one'), fakeBoard('two')]
    const { call } = await connect({ boards: [one.board, two.board] })
    const { value } = await call('post_message', { board: 'two', category: 'lobby', text: '0xabcd' })
    expect(value).toMatchObject({ board: 'two', hash: hashOf(99), category: 'lobby' })
    expect(one.posted).toEqual([])
    expect(two.posted).toHaveLength(1)
    expect(two.posted[0]).toContain(stringToHex('0xabcd').slice(2))
    expect(two.posted[0]).toContain(stringToHex('lobby', { size: 32 }).slice(2))
  })
})

describe('encode_category', () => {
  it('separates padded text from the keccak form, and decodes', async () => {
    const { call } = await connect({ boards: [fakeBoard('a').board] })
    const bytes32 = stringToHex('gasmoneyplease', { size: 32 })
    const expected = { name: 'gasmoneyplease', bytes32, keccak256: keccak256(stringToHex('gasmoneyplease')) }
    expect((await call('encode_category', { category: 'gasmoneyplease' })).value).toEqual(expected)
    expect((await call('encode_category', { category: bytes32 })).value).toEqual(expected)
    expect((await call('encode_category', { category: 'x'.repeat(33) })).isError).toBe(true)
  })
})

describe('the archive', () => {
  it('limits a text search to the 7 days before its end', async () => {
    const { board, queries } = fakeBoard('a', { chainId: 369, history: [archived(1, 'x'), archived(2, 'y')] })
    const { call } = await connect({ boards: [board, fakeBoard('no-history').board] })

    const { value } = await call('search_archive', { contains: 'x', until: '2026-10-08', limit: 1 })
    expect(queries[0]).toMatchObject({
      chainId: 369,
      contains: 'x',
      since: new Date('2026-10-01T23:59:59.999Z'),
      until: new Date('2026-10-08T23:59:59.999Z'),
      limit: 2,
    })
    expect(value.boards).toEqual([expect.objectContaining({ board: 'a', more: true })])
    expect(value.boards[0].messages).toHaveLength(1)

    await call('search_archive', {})
    expect(queries[1]!.since).toBeUndefined()
  })

  it('counts, and refuses a board with no archive', async () => {
    const { call } = await connect({
      boards: [fakeBoard('a', { history: [archived(1, 'x')] }).board, fakeBoard('bare').board],
    })
    expect((await call('count_archive')).value.boards).toEqual([{ board: 'a', count: 1 }])
    expect((await call('count_archive', { board: 'bare' })).text).toContain('has no archive')
  })
})
