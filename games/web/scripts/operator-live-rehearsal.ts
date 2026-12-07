/**
 * LIVE 943 rehearsal of the operator coin-flip walkthrough (open → settle → verify → refund), signed by a
 * throwaway PLAYER key — never valve_deployer. It drives the same model functions the screen's buttons use
 * (nextOperatorHeatIndex + operatorHeatLocations + operatorBetPlan, verifyOperatorRound, isStale) and sends
 * through the same RPC the UI adds to the wallet, with fees left to that RPC (as a browser wallet does).
 *
 * Fund the player first: 10 tPLS from https://faucet.v4.testnet.pulsechain.com, Chips from the
 * `chipsplease:943` board faucet (Arcade "get chips" on msgboard.xyz). Then:
 *   PLAYER_KEY_FILE=/path/to/key npx tsx scripts/operator-live-rehearsal.ts            # open + settle + verify
 *   PLAYER_KEY_FILE=… REFUND=0x<roundId> npx tsx scripts/operator-live-rehearsal.ts   # refund a stale round
 */
import { readFileSync } from 'node:fs'
import * as viem from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { chains, gameEscrowAbi, operatorCoinFlipAbi, poolLocationFor, randomAbi } from '@msgboard/games-core'
import { operatorBetPlan, operatorHeatLocations, nextOperatorHeatIndex, isStale, OPERATOR_POOL_SIZE } from '../src/model/operator-table'
import { verifyOperatorRound, type OperatorOpenedLog, type OperatorSettledLog } from '../src/lib/operatorIndex'

// Mirrors games/web/src/config.ts (943) — inline so this script needs no vite glob import.
const RPC = process.env.RPC_URL ?? 'https://games.msgboard.xyz/rpc/evm/943'
const RANDOM: viem.Hex = '0x775AF72d62c85d2F7f0Bcc05BAa4Be0830087217'
const OPERATOR: Parameters<typeof operatorBetPlan>[0] = {
  coinFlip: '0x0c80607ec07999cdab97d4374d6b7a3b5a6f1833',
  escrow: '0xb572481635904fe2e3957bc45d81be07337e0838',
  registry: '0xb202144ed8f2ae1c8a6262c241714c171b039cbc',
  policy: '0xe821380fee740210a51503ec086c4ba3074cb63e',
  deployBlock: '25121394',
  retired: [],
}
const TABLE_ID: viem.Hex = '0x3fa2c0761000611393da5f51cb05dbb676655415ca6451d8d1f397c154b63fac'
const SUBSET: viem.Hex[] = [
  '0xAe96b0748f933914867d59486251043790cB2896',
  '0x2a638D7135966a5cA1973c930bD0317cd7d6874c',
  '0x0D3148A85608708Fe944EE71E13B4C9181b7cc83',
]
const STAKE = viem.parseEther(process.env.STAKE ?? '1')
const SIDE = 0 // heads
const SETTLE_TIMEOUT_MS = 10 * 60_000

const ERC20_ABI = viem.parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function balanceOf(address a) view returns (uint256)'])

const keyFile = process.env.PLAYER_KEY_FILE
if (!keyFile) throw new Error('set PLAYER_KEY_FILE (a throwaway player key; never valve_deployer)')
const account = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim() as viem.Hex)
const pub = viem.createPublicClient({ chain: chains[943], transport: viem.http(RPC) })
const wallet = viem.createWalletClient({ account, chain: chains[943], transport: viem.http(RPC) })

const send = async (label: string, call: { address: viem.Hex; abi: viem.Abi; functionName: string; args: readonly unknown[] }) => {
  const { request } = await pub.simulateContract({ ...call, account })
  const hash = await wallet.writeContract(request)
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 })
  if (receipt.status !== 'success') throw new Error(`${label} reverted (${hash})`)
  console.log(`  ✓ ${label}  tx ${hash}  block ${receipt.blockNumber}`)
  return receipt
}

const roundLogs = async (eventName: 'RoundOpened' | 'RoundSettled' | 'RoundRefunded', roundId: viem.Hex, fromBlock: bigint) =>
  pub.getContractEvents({ address: OPERATOR.coinFlip, abi: operatorCoinFlipAbi, eventName, args: { roundId }, fromBlock })

const openSettleVerify = async () => {
  const chips = (await pub.readContract({ address: OPERATOR.coinFlip, abi: operatorCoinFlipAbi, functionName: 'tables', args: [TABLE_ID] }) as readonly unknown[])[1] as viem.Hex
  const tierPrice = (await pub.readContract({ address: OPERATOR.coinFlip, abi: operatorCoinFlipAbi, functionName: 'tierPriceOf', args: [TABLE_ID, STAKE] })) as bigint
  const isConsumed = async (k: bigint) => {
    const { offset, index } = poolLocationFor(k, 0n, OPERATOR_POOL_SIZE)
    try {
      return (await pub.readContract({
        address: RANDOM, abi: randomAbi, functionName: 'consumed',
        args: [{ provider: SUBSET[0]!, callAtChange: false, durationIsTimestamp: false, duration: 12n, token: chips, price: tierPrice, offset, index }],
      })) as boolean
    } catch {
      return false
    }
  }
  const heatIndex = await nextOperatorHeatIndex(isConsumed)
  const plan = operatorBetPlan(OPERATOR, SUBSET, TABLE_ID, SIDE, STAKE, operatorHeatLocations(SUBSET, heatIndex, chips, tierPrice))
  console.log(`OPEN — player ${account.address}, stake ${viem.formatEther(STAKE)} Chips on heads, pool slot ${heatIndex}`)
  await send('approve stake to GameEscrow', { address: chips, abi: ERC20_ABI, functionName: 'approve', args: [plan.approveTo, STAKE] })
  const consented = await pub.readContract({ address: OPERATOR.escrow, abi: gameEscrowAbi, functionName: 'playerAllowsGame', args: [account.address, OPERATOR.coinFlip] })
  if (!consented) await send('setPlayerGame (one-time consent)', { address: OPERATOR.escrow, abi: gameEscrowAbi, functionName: 'setPlayerGame', args: [OPERATOR.coinFlip, true] })
  const receipt = await send('open', { address: plan.openTo, abi: operatorCoinFlipAbi, functionName: 'open', args: plan.openArgs })
  const opened = viem.parseEventLogs({ abi: operatorCoinFlipAbi, eventName: 'RoundOpened', logs: receipt.logs })[0]!.args as unknown as OperatorOpenedLog
  const openedLog: OperatorOpenedLog = { ...opened, side: Number(opened.side), openedAtBlock: receipt.blockNumber }
  console.log(`  round ${openedLog.roundId}`)

  console.log('SETTLE — waiting for the validators to cast')
  const deadline = Date.now() + SETTLE_TIMEOUT_MS
  for (;;) {
    const [settled] = await roundLogs('RoundSettled', openedLog.roundId, receipt.blockNumber)
    if (settled) {
      const s = settled.args as unknown as OperatorSettledLog
      const settledLog: OperatorSettledLog = { ...s, settledAtBlock: settled.blockNumber }
      console.log(`  ✓ settled  tx ${settled.transactionHash}  block ${settled.blockNumber}  ${s.won ? 'won' : 'lost'}  seed ${s.seed}`)
      const { ok, reasons } = verifyOperatorRound(openedLog, settledLog)
      console.log(`VERIFY — ${ok ? '✓ seed parity matches the chain payout' : `✗ ${reasons.join('; ')}`}`)
      if (!ok) process.exit(1)
      return
    }
    if (Date.now() > deadline) {
      const head = await pub.getBlockNumber()
      console.log(`  ✗ not settled in ${SETTLE_TIMEOUT_MS / 60_000} min (opened ${receipt.blockNumber}, head ${head}); refundable once stale: rerun with REFUND=${openedLog.roundId}`)
      process.exit(1)
    }
    await new Promise((r) => setTimeout(r, 10_000))
  }
}

const refund = async (roundId: viem.Hex) => {
  const [opened] = await roundLogs('RoundOpened', roundId, 0n)
  if (!opened) throw new Error(`no RoundOpened for ${roundId}`)
  const head = await pub.getBlockNumber()
  if (!isStale(opened.blockNumber, head)) throw new Error(`not stale yet: opened ${opened.blockNumber}, head ${head} (needs +200)`)
  console.log(`REFUND — round ${roundId}`)
  await send('refundStale', { address: OPERATOR.coinFlip, abi: operatorCoinFlipAbi, functionName: 'refundStale', args: [roundId] })
}

const main = async () => {
  const pls = await pub.getBalance({ address: account.address })
  console.log(`943 head ${await pub.getBlockNumber()} · player ${account.address} · ${viem.formatEther(pls)} tPLS`)
  if (process.env.REFUND) await refund(process.env.REFUND as viem.Hex)
  else await openSettleVerify()
}

main().catch((e) => {
  console.error('\nLIVE REHEARSAL FAILED:', e instanceof Error ? e.message.split('\n').slice(0, 4).join(' ') : e)
  process.exit(1)
})
