import { describe, expect, it, vi } from 'vitest'
import { type Hex, keccak256, toHex } from 'viem'
import {
  type BoardClient,
  type SignatureRecord,
  categoryKey,
  encodeRecord,
  isoDay,
} from '@msgboard/cosign'
import type { Content } from '@msgboard/sdk'
import {
  INDEX_SCOPE,
  PETITION_NS,
  type Petition,
  derivePetitionId,
  legacyPetitionId,
  encodePetition,
  signScope,
} from '@msgboard/petition'
import type { Archive, ArchiveQuery, ArchivedMessage } from '../../src/archive.js'
import { type PetitionDeps, handlePetitionRequest } from '../../src/petition/handler.js'
import { matchPetitionRoute } from '../../src/petition/router.js'

const NOW = new Date('2026-06-13T12:00:00.000Z')
const addr = (n: number): Hex => `0x${n.toString(16).padStart(40, '0')}` as Hex
const dayMs = 24 * 60 * 60 * 1000

const petition = (statement: string, salt: Hex): Petition => {
  const creator = addr(1)
  const id = derivePetitionId({ statement, creator, salt, chainId: 943 })
  return { id, statement, creator, createdAt: Math.floor(NOW.getTime() / 1000), chainId: 943, salt }
}

const rec = (signer: Hex): SignatureRecord => ({
  digest: `0x${'aa'.repeat(32)}` as Hex,
  signer,
  signature: `0x${'cd'.repeat(65)}` as Hex,
  scheme: 0,
  meta: '0x',
})

const boardRows = (datas: Hex[]) =>
  datas.map(
    (data, i) =>
      ({
        version: '0x1',
        blockHash: `0x${'00'.repeat(32)}`,
        category: '0x',
        data,
        nonce: '0x0',
        workMultiplier: '0x1',
        workDivisor: '0x1',
        blockNumber: toHex(i),
        hash: keccak256(data),
      }) as unknown,
  )

const fakeBoard = (byCategory: Record<Hex, Hex[]>): BoardClient => ({
  addMessage: async () => '0x',
  content: async ({ category }) =>
    ({ [category]: boardRows(byCategory[category] ?? []) }) as Content,
})

const fakeArchive = (byCategory: Record<Hex, Hex[]>): Archive => ({
  migrate: async () => {},
  record: async () => {},
  prune: async () => {},
  query: async (q: ArchiveQuery): Promise<ArchivedMessage[]> =>
    (byCategory[q.category as Hex] ?? []).map(
      (data, i) =>
        ({
          hash: keccak256(data),
          chain_id: 943,
          category: q.category ?? null,
          category_text: null,
          data,
          data_text: null,
          block_number: String(i),
          block_hash: null,
          first_seen_at: '2026-06-01T00:00:00.000Z',
        }) as ArchivedMessage,
    ),
})

const deps = (board: BoardClient, archive?: Archive, boardRetentionDays = 30): PetitionDeps => ({
  board,
  archive,
  boardRetentionDays,
  now: () => NOW,
})

const oldIsoDay = (daysAgo: number): string => isoDay(new Date(NOW.getTime() - daysAgo * dayMs))

describe('handlePetitionRequest', () => {
  it('index: returns decoded descriptors posted across board+archive, deduped by id', async () => {
    const p1 = petition('build a park', `0x${'01'.repeat(32)}` as Hex)
    const p2 = petition('fix the road', `0x${'02'.repeat(32)}` as Hex)
    const todayCat = categoryKey(PETITION_NS, INDEX_SCOPE, isoDay(NOW))
    const oldCat = categoryKey(PETITION_NS, INDEX_SCOPE, oldIsoDay(5))

    const board = fakeBoard({ [todayCat]: [encodePetition(p1)] })
    const archive = fakeArchive({ [oldCat]: [encodePetition(p2)] })

    const route = matchPetitionRoute('/petition/index')!
    const r = await handlePetitionRequest(
      route,
      new URLSearchParams('days=7'),
      deps(board, archive, 3),
    )
    expect(r.status).toBe(200)
    const body = r.body as { petitions: Petition[] }
    expect(body.petitions.map((p) => p.id).sort()).toEqual([p1.id, p2.id].sort())
    // JSON-safe: descriptor fields round-trip through JSON.stringify without loss.
    expect(JSON.parse(JSON.stringify(body))).toEqual(body)
  })

  it('index: 502 when the board fetch fails', async () => {
    const board: BoardClient = {
      addMessage: async () => '0x',
      content: async () => {
        throw new Error('rpc down')
      },
    }
    const route = matchPetitionRoute('/petition/index')!
    const r = await handlePetitionRequest(route, new URLSearchParams(), deps(board))
    expect(r.status).toBe(502)
    expect((r.body as { error: string }).error).toBe('fetch failed') // upstream text stays in the log
  })

  it('tally: returns a deduped count over board+archive', async () => {
    const id = `0x${'03'.repeat(32)}` as Hex
    const scope = signScope(id)
    const todayCat = categoryKey(PETITION_NS, scope, isoDay(NOW))
    const oldCat = categoryKey(PETITION_NS, scope, oldIsoDay(5))

    const board = fakeBoard({
      [todayCat]: [encodeRecord(rec(addr(1))), encodeRecord(rec(addr(2)))],
    })
    const archive = fakeArchive({
      [oldCat]: [encodeRecord(rec(addr(2))), encodeRecord(rec(addr(3)))],
    })

    const route = matchPetitionRoute(`/petition/${id}/tally`)!
    const r = await handlePetitionRequest(
      route,
      new URLSearchParams('days=7'),
      deps(board, archive, 3),
    )
    expect(r.status).toBe(200)
    const body = r.body as { id: Hex; count: number; signers: Hex[] }
    expect(body.id).toBe(id)
    expect(body.count).toBe(3) // addr(2) deduped across board+archive
    expect(body.signers.sort()).toEqual([addr(1), addr(2), addr(3)].sort())
  })

  it('tally: signers default-cap at 200 (not the full set) and page via offset/limit', async () => {
    const id = `0x${'06'.repeat(32)}` as Hex
    const scope = signScope(id)
    const todayCat = categoryKey(PETITION_NS, scope, isoDay(NOW))
    const signers = Array.from({ length: 250 }, (_, i) => addr(i + 1))
    const board = fakeBoard({ [todayCat]: signers.map((a) => encodeRecord(rec(a))) })
    const route = matchPetitionRoute(`/petition/${id}/tally`)!

    // No ?limit — must NOT dump all 250 signers.
    const noLimit = await handlePetitionRequest(route, new URLSearchParams('days=7'), deps(board))
    expect(noLimit.status).toBe(200)
    const bodyNoLimit = noLimit.body as { count: number; signers: Hex[] }
    expect(bodyNoLimit.count).toBe(250) // count is always the FULL deduped signer count
    expect(bodyNoLimit.signers).toHaveLength(200) // signers is capped to the default page size

    // Page through the rest via offset/limit.
    const page2 = await handlePetitionRequest(
      route,
      new URLSearchParams('days=7&offset=200&limit=100'),
      deps(board),
    )
    const bodyPage2 = page2.body as { count: number; signers: Hex[] }
    expect(bodyPage2.count).toBe(250)
    expect(bodyPage2.signers).toHaveLength(50) // the remaining 50 signers
    expect(new Set([...bodyNoLimit.signers, ...bodyPage2.signers]).size).toBe(250) // union = all
  })

  it('signatures: supports offset/limit pagination', async () => {
    const id = `0x${'04'.repeat(32)}` as Hex
    const scope = signScope(id)
    const todayCat = categoryKey(PETITION_NS, scope, isoDay(NOW))
    const board = fakeBoard({
      [todayCat]: [addr(1), addr(2), addr(3)].map((a) => encodeRecord(rec(a))),
    })

    const route = matchPetitionRoute(`/petition/${id}/signatures`)!
    const full = await handlePetitionRequest(route, new URLSearchParams('days=7'), deps(board))
    expect((full.body as { total: number }).total).toBe(3)
    expect((full.body as { signatures: unknown[] }).signatures).toHaveLength(3)

    const page = await handlePetitionRequest(
      route,
      new URLSearchParams('days=7&offset=1&limit=1'),
      deps(board),
    )
    expect(page.status).toBe(200)
    const body = page.body as { signatures: { signer: Hex }[]; total: number }
    expect(body.signatures).toHaveLength(1)
    expect(body.total).toBe(3)
  })

  it('signatures: 502 when the board fetch fails', async () => {
    const id = `0x${'05'.repeat(32)}` as Hex
    const board: BoardClient = {
      addMessage: async () => '0x',
      content: async () => {
        throw new Error('rpc down')
      },
    }
    const route = matchPetitionRoute(`/petition/${id}/signatures`)!
    const r = await handlePetitionRequest(route, new URLSearchParams(), deps(board))
    expect(r.status).toBe(502)
  })

  it('clamps days over windowDays (does not error)', async () => {
    let askedDays = 0
    const board: BoardClient = {
      addMessage: async () => '0x',
      content: async ({ category }) => {
        askedDays++
        return { [category]: [] } as Content
      },
    }
    const route = matchPetitionRoute('/petition/index')!
    const r = await handlePetitionRequest(route, new URLSearchParams('days=999'), deps(board))
    expect(r.status).toBe(200)
    expect(askedDays).toBe(7) // clamped to the default windowDays, so 7 categories fetched
  })
})

describe('handlePetitionRequest: chains', () => {
  const on = (chainId: number, statement: string): Petition => {
    const salt = `0x${'05'.repeat(32)}` as Hex
    const creator = addr(1)
    const id = derivePetitionId({ statement, creator, salt, chainId })
    return { id, statement, creator, createdAt: Math.floor(NOW.getTime() / 1000), chainId, salt }
  }
  const todayCat = categoryKey(PETITION_NS, INDEX_SCOPE, isoDay(NOW))
  const index = matchPetitionRoute('/petition/index')!
  const ids = (r: { body: unknown }) => (r.body as { petitions: Petition[] }).petitions.map((p) => p.id)

  it('?chainId= picks that chain board; other chains and copies drop', async () => {
    const p943 = on(943, 'testnet')
    const p369 = on(369, 'mainnet')
    const copy = { ...p943, chainId: 369 } // a 943 id with its chain swapped
    const board943 = fakeBoard({ [todayCat]: [encodePetition(p943), encodePetition(p369)] })
    const board369 = fakeBoard({ [todayCat]: [encodePetition(p369), encodePetition(copy)] })
    const d: PetitionDeps = { ...deps(board943), chainId: 943, boards: { 369: board369 } }

    expect(ids(await handlePetitionRequest(index, new URLSearchParams(), d))).toEqual([p943.id])
    expect(ids(await handlePetitionRequest(index, new URLSearchParams('chainId=943'), d))).toEqual([p943.id])
    expect(ids(await handlePetitionRequest(index, new URLSearchParams('chainId=369'), d))).toEqual([p369.id])
  })

  it('502 body never carries the RPC key from an upstream error', async () => {
    const leaky: BoardClient = {
      addMessage: async () => '0x',
      content: async () => {
        // viem quotes the request URL, key and all.
        throw new Error('HTTP request failed. URL: https://one.valve.city/rpc/vk_SeCrEt123/evm/369')
      },
    }
    const d: PetitionDeps = { ...deps(fakeBoard({})), chainId: 943, boards: { 369: leaky } }
    const tally = matchPetitionRoute(`/petition/0x${'08'.repeat(32)}/tally`)!
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: string) => void errors.push(m))
    try {
      for (const route of [index, tally]) {
        const r = await handlePetitionRequest(route, new URLSearchParams('chainId=369'), d)
        expect(r.status).toBe(502)
        const body = JSON.stringify(r.body)
        expect(body).not.toContain('vk_')
        expect(body).not.toContain('/rpc/')
      }
    } finally {
      spy.mockRestore()
    }
    expect(errors.join('\n')).toContain('/rpc/***/evm/369')
    expect(errors.join('\n')).not.toContain('SeCrEt')
  })

  it('400 for a chain with no board', async () => {
    const d: PetitionDeps = { ...deps(fakeBoard({})), chainId: 943 }
    const r = await handlePetitionRequest(index, new URLSearchParams('chainId=1'), d)
    expect(r.status).toBe(400)
  })

  it('archive reads carry the chain filter', async () => {
    const asked: (number | undefined)[] = []
    const archive: Archive = {
      ...fakeArchive({}),
      query: async (q: ArchiveQuery) => {
        asked.push(q.chainId)
        return []
      },
    }
    const d: PetitionDeps = { ...deps(fakeBoard({}), archive, 1), chainId: 943, boards: { 369: fakeBoard({}) } }
    const tally = matchPetitionRoute(`/petition/0x${'06'.repeat(32)}/tally`)!
    await handlePetitionRequest(index, new URLSearchParams('chainId=369&days=3'), d)
    await handlePetitionRequest(tally, new URLSearchParams('chainId=369&days=3'), d)
    expect(asked.length).toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set([369]))
  })

  it('keeps a legacy (chainless) 943 id readable', async () => {
    const p = petition('old bot petition', `0x${'07'.repeat(32)}` as Hex)
    const legacy = { ...p, id: legacyPetitionId(p) }
    const d: PetitionDeps = { ...deps(fakeBoard({ [todayCat]: [encodePetition(legacy)] })), chainId: 943 }
    expect(ids(await handlePetitionRequest(index, new URLSearchParams(), d))).toEqual([legacy.id])
  })
})
