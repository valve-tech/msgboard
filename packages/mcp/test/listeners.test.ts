import type { RPCMessage } from '@msgboard/sdk'
import { describe, expect, it, vi } from 'vitest'
import { connect, fakeBoard, message } from './fakes.js'

const texts = ({ value }: { value: any }) => value.messages.map((m: any) => m.text)

describe('listeners', () => {
  it('skips what was on the board, and wakes a waiting read when a message is pushed', async () => {
    const { board } = fakeBoard('a', { held: [message(1, 'before')] })
    const close = vi.fn(async () => {})
    let push = (_: RPCMessage) => {}
    board.subscribe = async (handler) => {
      push = handler
      return close
    }
    const { call } = await connect({ boards: [board], listeners: true })
    const { value } = await call('start_listener')
    expect(value).toMatchObject({ board: 'a', live: true })

    const waiting = call('read_listener', { id: value.id, waitSeconds: 30 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    push(message(2, 'pushed'))
    push(message(2, 'pushed'))
    expect(texts(await waiting)).toEqual(['pushed'])
    expect(texts(await call('read_listener', { id: value.id, waitSeconds: 0 }))).toEqual([])

    await call('stop_listener', { id: value.id })
    expect(close).toHaveBeenCalledOnce()
    expect((await call('read_listener', { id: value.id })).isError).toBe(true)
  })

  it('reads the board itself, so a message missed by the socket still arrives once', async () => {
    const { board, held } = fakeBoard('a')
    board.subscribe = async () => async () => {}
    const { call } = await connect({ boards: [board], listeners: true })
    const { id } = (await call('start_listener')).value
    held.push(message(3, 'missed'))
    expect(texts(await call('read_listener', { id, waitSeconds: 0 }))).toEqual(['missed'])
    expect(texts(await call('read_listener', { id, waitSeconds: 0 }))).toEqual([])
  })

  it('keeps a message queued when the read that waited for it was cancelled', async () => {
    const { board } = fakeBoard('a')
    let push = (_: RPCMessage) => {}
    board.subscribe = async (handler) => {
      push = handler
      return async () => {}
    }
    const { call } = await connect({ boards: [board], listeners: true })
    const { id } = (await call('start_listener')).value
    const cancel = new AbortController()
    const abandoned = call('read_listener', { id, waitSeconds: 30 }, { signal: cancel.signal })
    await new Promise((resolve) => setTimeout(resolve, 20))
    cancel.abort()
    await expect(abandoned).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 20))
    push(message(4, 'kept'))
    expect(texts(await call('read_listener', { id, waitSeconds: 0 }))).toEqual(['kept'])
  })

  it('hands over pushed messages while the node fails, and says when it could not check', async () => {
    const { board, state } = fakeBoard('a')
    let push = (_: RPCMessage) => {}
    board.subscribe = async (handler) => {
      push = handler
      return async () => {}
    }
    const { call } = await connect({ boards: [board], listeners: true })
    const { id } = (await call('start_listener')).value
    state.down = 'HTTP 429'
    push(message(5, 'pushed'))
    expect(texts(await call('read_listener', { id, waitSeconds: 0 }))).toEqual(['pushed'])
    expect((await call('read_listener', { id, waitSeconds: 0 })).value).toMatchObject({ messages: [], warning: 'HTTP 429' })
  })

  it('polls, and says why, when the board cannot push', async () => {
    const { board } = fakeBoard('a')
    board.subscribe = async () => {
      throw new Error('refused by wss://rpc.example/PRIVATE-PART')
    }
    const { call } = await connect({ boards: [board], listeners: true })
    expect((await call('start_listener')).value).toMatchObject({ live: false, pollingBecause: 'refused by [endpoint]' })
  })
})
