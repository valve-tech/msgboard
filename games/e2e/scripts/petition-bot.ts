/**
 * petition-bot.ts — the actor-fleet entrypoint that SEEDS + DRIVES the `@msgboard/petition`
 * capture→settle loop on chain 943. Mirrors the other fleet actors (chip-faucet, cosign-bot,
 * landing-house): env-driven, mnemonic-indexed keys, a startup banner the deploy greps.
 *
 * Two phases, run once at start AND every `SETTLE_INTERVAL_MS` thereafter (both attempt/attemptRead-
 * guarded — see the "resilience" note below), per the design in `packages/petition`:
 *   1. CAPTURE — ensure each `PETITION_STATEMENTS` entry exists as a petition (`readPetitions` +
 *      `createPetition` if absent, creator = mnemonic CREATOR_INDEX, id derived from a deterministic
 *      per-statement salt so a restart never double-creates); then have `SIGNER_COUNT` mnemonic-
 *      indexed keys (SIGNER_START_INDEX..) `signPetition` each petition they haven't already signed
 *      (dedup via `readPetitionSignatures`). Re-running this on every tick (not just at start) means
 *      a statement added to `PETITION_STATEMENTS` after the process started still gets seeded.
 *   2. SETTLE — per petition, recompute which captured signatures VERIFY (`verifySignature`) and are
 *      not yet recorded on-chain (`PetitionSignatures.signed`), and `submitBatch` the outstanding set
 *      with explicit EIP-1559 fees (`sendAs`/`flooredFees` from actor-common — never the node's
 *      ~100k-gwei suggestion).
 *
 * RESILIENCE: every board/chain read either phase depends on goes through `attempt`
 * (fire-and-forget actions) or `attemptRead` (reads whose result is needed) — both log one line and
 * return/continue rather than throw. So a transient board/RPC hiccup, even on the very first tick,
 * can never propagate out of `tick()` to `main().catch` → `process.exit(1)`; the process stays up
 * and the next tick retries.
 *
 * PETITION_VERIFIER (the deployed PetitionSignatures address) is env-driven because
 * `@msgboard/petition`'s `deployments` registry is still `{}`. Signing is domain-bound to
 * `verifyingContract` (see `petitionDigest`), so with no real verifier there is nothing correct to
 * sign OR settle against yet — when it's unset the bot ONLY ensures petitions exist on the board
 * (capture's create step) and skips both signing and settling, logging a loud warning. This avoids
 * ever posting a signature under a placeholder domain that would need re-signing (and could
 * wrongly dedup-block a later correct signature) once the real verifier is configured.
 *
 * Board posting reuses the same MsgBoardClient + `doPoW` cascade (native→WASM→JS) `cosign-bot.ts`
 * uses — fine at this actor's cadence (a handful of posts at start, then an occasional settle tx;
 * no tight co-sign timeout to race like the landing house's real-time flow).
 *
 * Env (defaults in parens):
 *   MNEMONIC              required — bot keys are mnemonic-indexed.
 *   CHAIN (943)           the chain the petition bot serves.
 *   RPC                   required — chain reads + the msgboard_ board module (same valve endpoint
 *                         other 943 actors use serves both).
 *   BOARD_RPC (= RPC)     override if the board module lives on a different endpoint.
 *   PETITION_VERIFIER     the deployed PetitionSignatures address on 943. Unset → capture-only
 *                         (create petitions; no signing, no settle) + a loud warning.
 *   PETITION_STATEMENTS   JSON array of statement strings to ensure exist, e.g. '["Free the whales"]'.
 *   SIGNER_COUNT (5)      how many mnemonic-indexed keys co-sign each petition.
 *   CREATOR_INDEX (0)     mnemonic addressIndex for the petition creator / settle submitter.
 *   SIGNER_START_INDEX(1) first mnemonic addressIndex signers are derived from (SIGNER_COUNT keys,
 *                         contiguous from here).
 *   SETTLE_INTERVAL_MS    tick cadence (capture + settle, both re-run every tick). Default 300000 (5 min).
 *   PETITION_WINDOW_DAYS  rolling read window for petitions/signatures. Default 30.
 *   DRY_RUN               if set, log intended create/sign/settle actions; post/send nothing.
 *   ONCE                  if set, run a single tick (capture + settle) then exit (smoke / typecheck).
 *   NO_SETTLE             if set, run CAPTURE only (create + gas-free PoW-signed board posts) and SKIP
 *                         the on-chain SETTLE (submitBatch) phase, which needs 943 gas + a funded
 *                         CREATOR_INDEX. Lets a fleet drive continuous gas-free petition sending
 *                         without funding any key (see scripts/petition-fleet.sh).
 */
import * as viem from 'viem'
import type { GamesChainId } from '@msgboard/games-core'
import { MsgBoardClient, type Content, type MessageSeed, type Provider } from '@msgboard/sdk'
import type { BoardClient, SignatureRecord } from '@msgboard/cosign'
import {
  type Petition,
  createPetition,
  signPetition,
  readPetitions,
  readPetitionSignatures,
  tally,
  verifySignature,
  buildSubmitBatchArgs,
  PETITION_SIGNATURES_ABI,
  statementsFromHeadlines,
} from '@msgboard/petition'
import { fetchHeadlines } from './petition-headlines.js'
import { makeActor, sendAs } from './actor-common'
import { petitionsNeedingCreation, outstandingToSettle } from './petition-bot-logic'

const env = process.env
const CHAIN = (env.CHAIN ? Number(env.CHAIN) : 943) as GamesChainId
const RPC = env.RPC
const BOARD_RPC = env.BOARD_RPC || RPC
const PETITION_VERIFIER = (env.PETITION_VERIFIER ?? '').trim() as viem.Hex | ''
const STATEMENTS: string[] = JSON.parse(env.PETITION_STATEMENTS ?? '[]')
// Headline-sourced statements. On by default: a fixed list produces the same
// petitions forever, and on the box it was never set at all, so the bot seeded
// nothing. Set PETITION_FROM_HEADLINES=0 to go back to the fixed list only.
const FROM_HEADLINES = (env.PETITION_FROM_HEADLINES ?? '1') !== '0'
// How many NEW petitions one tick may create from headlines.
const HEADLINE_MAX = Number(env.PETITION_HEADLINE_MAX ?? '3')
const SIGNER_COUNT = Number(env.SIGNER_COUNT ?? '5')
const CREATOR_INDEX = Number(env.CREATOR_INDEX ?? '0')
const SIGNER_START_INDEX = Number(env.SIGNER_START_INDEX ?? '1')
const SETTLE_INTERVAL_MS = Number(env.SETTLE_INTERVAL_MS ?? '300000') // 5 min
const WINDOW_DAYS = Number(env.PETITION_WINDOW_DAYS ?? '30')
const DRY_RUN = !!env.DRY_RUN
// Gas-free mode: capture (create + PoW-signed board posts) only, skip the on-chain submitBatch settle.
const NO_SETTLE = !!env.NO_SETTLE

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-4)}`
const oneLine = (e: unknown) => (e as Error)?.message?.split('\n')[0] ?? String(e)

/** Deterministic per-statement salt, so a restart re-derives the SAME petition id (idempotent). */
const saltFor = (statement: string): viem.Hex => viem.keccak256(viem.toBytes(`petition-bot:${statement}`))

const main = async () => {
  if (!env.MNEMONIC) throw new Error('MNEMONIC required')
  if (!RPC) throw new Error('RPC required')

  const creator = makeActor(CHAIN, env.MNEMONIC, CREATOR_INDEX, RPC)
  const signers = Array.from({ length: SIGNER_COUNT }, (_, i) =>
    makeActor(CHAIN, env.MNEMONIC!, SIGNER_START_INDEX + i, RPC),
  )

  // The deploy greps this banner prefix; the address is the petition creator + settle submitter
  // (needs 943 gas for submitBatch; board posts are gas-free, PoW only).
  console.log(`petition bot on chain ${CHAIN} @ ${creator.account.address}`)

  if (!PETITION_VERIFIER) {
    console.error(
      'petition bot: PETITION_VERIFIER unset — running capture-only (ensuring petitions exist on the ' +
        'board); signing + settle are skipped until a real PetitionSignatures address is configured ' +
        '(signatures are domain-bound to it, so there is nothing correct to sign yet)',
    )
  }
  if (STATEMENTS.length === 0 && !FROM_HEADLINES) {
    console.error(
      'petition bot: PETITION_STATEMENTS is empty and PETITION_FROM_HEADLINES=0 — nothing to seed',
    )
  }

  // Board client: MsgBoardClient + the SDK's doPoW cascade (native→WASM→JS), mirroring cosign-bot.ts.
  // DRY_RUN posts NOTHING — addMessage short-circuits before any PoW grind or RPC submit.
  const boardProvider = makeActor(CHAIN, env.MNEMONIC!, CREATOR_INDEX, BOARD_RPC).publicClient
  const boardClient = new MsgBoardClient(boardProvider as unknown as Provider)
  const board: BoardClient = {
    async addMessage({ category, data }: { category: viem.Hex; data: viem.Hex }): Promise<unknown> {
      if (DRY_RUN) {
        console.log(`[dry-run] addMessage category=${short(category)} data=${short(data)}`)
        return { dryRun: true }
      }
      const { message } = await boardClient.doPoW(category, data)
      return boardClient.addMessage(message as MessageSeed)
    },
    content({ category }: { category: viem.Hex }): Promise<Content> {
      return boardClient.content({ category })
    },
  }

  try {
    const status = await boardClient.status()
    boardClient.setDifficultyFactors(BigInt(status.workMultiplier), BigInt(status.workDivisor))
  } catch (e) {
    console.error(`petition bot: board status probe failed, using default difficulty: ${oneLine(e)}`)
  }

  /** One action; a failure logs one line and never aborts the tick. */
  const attempt = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e) {
      console.error(`petition bot: ${label}: ${oneLine(e)}`)
    }
  }

  /** Same contract as `attempt`, but for a READ whose result the caller needs: a failure logs one
   *  line and yields `undefined` instead of throwing, so a transient board/RPC error can never
   *  escape `capture`/`settle` and kill the process. */
  const attemptRead = async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn()
    } catch (e) {
      console.error(`petition bot: ${label}: ${oneLine(e)}`)
      return undefined
    }
  }

  // ── CAPTURE (at start, then every SETTLE_INTERVAL_MS): ensure petitions exist, then have
  //    SIGNER_COUNT keys sign them. Every read is `attemptRead`-guarded so a transient board/RPC
  //    failure logs one line and returns/continues instead of throwing out of `capture`. ──
  const capture = async () => {
    const existing = await attemptRead('capture: readPetitions', () => readPetitions(board, WINDOW_DAYS))
    if (existing === undefined) return
    // Today's headlines, turned into petitions. Deterministic: the same headline
    // always yields the same statement, so the same id, so an existing petition
    // is recognised rather than recreated. A dead feed yields none and the tick
    // proceeds on the fixed list alone.
    let generated: string[] = []
    if (FROM_HEADLINES) {
      const headlines = await fetchHeadlines({ fetcher: (u, i) => fetch(u, i), env })
      generated = statementsFromHeadlines(headlines, { max: HEADLINE_MAX })
      if (generated.length > 0) {
        console.log(`petition bot: ${generated.length} statement(s) from ${headlines.length} headline(s)`)
      }
    }
    const wanted = [...new Set([...STATEMENTS, ...generated])]
    const toCreate = petitionsNeedingCreation({
      existing,
      wanted,
      creator: creator.account.address,
      saltFor,
      chainId: CHAIN,
    })
    for (const { statement, id, salt } of toCreate) {
      await attempt(`create petition ${short(id)}`, async () => {
        if (DRY_RUN) {
          console.log(`[dry-run] would create petition ${short(id)}: "${statement}"`)
          return
        }
        const p: Petition = {
          id,
          statement,
          creator: creator.account.address,
          createdAt: Math.floor(Date.now() / 1000),
          chainId: CHAIN,
          salt,
        }
        await createPetition(board, p)
        console.log(`petition bot: created petition ${short(id)}: "${statement}"`)
      })
    }

    if (!PETITION_VERIFIER) return // capture-only: no domain to sign against yet

    // Re-read so newly-created petitions above are included in the signing pass.
    const petitions = await attemptRead('capture: re-read readPetitions', () => readPetitions(board, WINDOW_DAYS))
    if (petitions === undefined) return
    for (const p of petitions) {
      const existingSigs = await attemptRead(
        `capture: readPetitionSignatures ${short(p.id)}`,
        () => readPetitionSignatures(board, p.id, WINDOW_DAYS),
      )
      if (existingSigs === undefined) continue // transient read failure — try this petition next tick
      const already = new Set(existingSigs.map((r) => r.signer.toLowerCase()))
      for (const signer of signers) {
        if (already.has(signer.account.address.toLowerCase())) continue
        await attempt(`sign petition ${short(p.id)} as ${short(signer.account.address)}`, async () => {
          if (DRY_RUN) {
            console.log(`[dry-run] would sign petition ${short(p.id)} as ${signer.account.address}`)
            return
          }
          await signPetition(board, p, PETITION_VERIFIER as viem.Hex, (digest) => signer.account.sign({ hash: digest }))
          console.log(`petition bot: ${short(signer.account.address)} signed petition ${short(p.id)}`)
        })
      }
    }
  }

  // ── SETTLE (at start + every SETTLE_INTERVAL_MS): submitBatch the outstanding signers ──
  const settle = async () => {
    if (!PETITION_VERIFIER) return // nothing to read/settle against
    const verifier = PETITION_VERIFIER as viem.Hex
    const petitions = await attemptRead('settle: readPetitions', () => readPetitions(board, WINDOW_DAYS))
    if (petitions === undefined) return
    for (const p of petitions) {
      await attempt(`settle petition ${short(p.id)}`, async () => {
        const records = await readPetitionSignatures(board, p.id, WINDOW_DAYS)
        const { count: capturedTotal } = tally(records)

        // Keep one verified record per signer whose signature verifies against the real domain. Any
        // digest-matching signature is equally valid to submit, so which one wins doesn't matter —
        // note the loop below does NOT keep the newest: `keysForWindow` yields today's category
        // first then older days descending, and each later (older-day) match here OVERWRITES the
        // map entry, so the record actually retained per signer is the OLDEST match, not the latest.
        const verifiedBySigner = new Map<string, SignatureRecord>()
        for (const r of records) {
          if (await verifySignature(p, r, verifier)) verifiedBySigner.set(r.signer.toLowerCase(), r)
        }
        const capturedSigners = [...verifiedBySigner.keys()] as viem.Hex[]

        const settledSigners: viem.Hex[] = []
        for (const s of capturedSigners) {
          const isSigned = (await creator.publicClient.readContract({
            address: verifier,
            abi: PETITION_SIGNATURES_ABI,
            functionName: 'signed',
            args: [p.id, s],
          })) as boolean
          if (isSigned) settledSigners.push(s)
        }

        const outstanding = outstandingToSettle(capturedSigners, settledSigners)
        if (outstanding.length === 0) {
          console.log(
            `petition bot: petition ${short(p.id)} — ${capturedTotal} captured, nothing outstanding to settle`,
          )
          return
        }
        if (DRY_RUN) {
          console.log(
            `[dry-run] would submitBatch petition ${short(p.id)} for ${outstanding.length} signer(s): ` +
              outstanding.map(short).join(', '),
          )
          return
        }
        const signatures = outstanding.map((signer) => verifiedBySigner.get(signer.toLowerCase())!.signature)
        const args = buildSubmitBatchArgs(p, outstanding, signatures)
        const receipt = await sendAs(creator.publicClient, creator.wallet, {
          address: verifier,
          abi: PETITION_SIGNATURES_ABI as viem.Abi,
          functionName: 'submitBatch',
          args,
        })
        console.log(
          `petition bot: settled ${outstanding.length} signer(s) for petition ${short(p.id)} (tx ${receipt.transactionHash})`,
        )
      })
    }
  }

  // One tick = capture (ensure petitions + signatures) then settle (submitBatch outstanding). Both
  // phases are internally attempt/attemptRead-guarded, so `tick` itself never throws — a transient
  // board/RPC failure logs one line and the NEXT tick (interval or restart) retries; it can never
  // kill this long-running process. Run every SETTLE_INTERVAL_MS (not just once at startup) so the
  // bot both self-heals from a failed startup tick and keeps seeding/signing newly-added statements
  // over time, not only at process start.
  const tick = async () => {
    await attempt('capture tick', capture)
    if (NO_SETTLE) return // gas-free mode: skip the on-chain submitBatch settle (see NO_SETTLE above)
    await attempt('settle tick', settle)
  }

  await tick() // guarded initial kick — no unguarded await here that can exit the process

  if (env.ONCE === 'true') return

  const tickTimer = setInterval(() => { void tick() }, SETTLE_INTERVAL_MS)

  const shutdown = (sig: string) => {
    console.log(`\n${sig} — stopping petition bot…`)
    clearInterval(tickTimer)
    process.exit(0)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
