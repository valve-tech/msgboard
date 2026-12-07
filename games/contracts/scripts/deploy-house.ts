/**
 * Deploy the PATCHED HouseChannel and configure it — one operator script.
 *
 * Deploys the patched contract against the EXISTING Chips token, then runs configureHouse
 * (setHouseKey → optional mint → fund). With MIGRATE_FROM set, it first withdraws the retired
 * channel's idle pool so the new one is funded from it.
 *
 *   forge build   # in games/contracts: the deploy reads forge-out (shanghai)
 *   PRIVATE_KEY=<valve_deployer> MIGRATE_FROM=<old channel> npx tsx scripts/deploy-house.ts             # dry run
 *   DEPLOY_EXECUTE=1 PRIVATE_KEY=<valve_deployer> MIGRATE_FROM=<old channel> npx tsx scripts/deploy-house.ts
 *
 * PULSECHAIN GAS: every transaction is sent LEGACY (type-0) with a gas price read live from the
 * chain and buffered (scripts/gas.ts). Default EIP-1559 estimation is NOT used — on PulseChain the
 * ~0 base fee makes it unreliable.
 *
 * Safety: `main()` DRY-RUNS by default (prints the plan + resolved gas, sends nothing). It only
 * broadcasts when DEPLOY_EXECUTE=1. Importing this module never sends anything.
 */
import * as viem from 'viem'
import { configureHouse, type ConfigureHouseResult } from './configure-house'
import { resolveLegacyFee, type LegacyFee } from './gas'

const ownableAbi = [
  { name: 'owner', type: 'function', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' },
  { name: 'houseKey', type: 'function', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' },
  { name: 'housePool', type: 'function', inputs: [], outputs: [{ type: 'uint256' }], stateMutability: 'view' },
  { name: 'chips', type: 'function', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' },
] as const satisfies viem.Abi

const withdrawAbi = [
  { name: 'withdrawHouse', type: 'function', inputs: [{ name: 'amount', type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
] as const satisfies viem.Abi

export interface DeployHouseChannelOpts {
  walletClient: viem.WalletClient
  publicClient: viem.PublicClient
  abi: viem.Abi
  bytecode: viem.Hex
  /** existing Chips ERC-20 the new channel will escrow. */
  chips: viem.Hex
  /** resolved legacy fee (so the caller controls / can log the exact gas price). */
  fee: LegacyFee
  /** optional explicit deploy gas limit; omit to let the node estimate. */
  gas?: bigint
}

/** Deploy HouseChannel(chips) with a legacy fee and return its address. */
export async function deployHouseChannel(opts: DeployHouseChannelOpts): Promise<viem.Hex> {
  const { walletClient, publicClient, abi, bytecode, chips, fee, gas } = opts
  const account = walletClient.account
  if (!account) throw new Error('walletClient must have an account set')

  const hash = await walletClient.deployContract({
    abi, bytecode, args: [chips],
    account, chain: walletClient.chain,
    gasPrice: fee.gasPrice, type: 'legacy', // legacy type-0; never 1559 on PulseChain
    ...(gas !== undefined ? { gas } : {}),
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`HouseChannel deploy reverted (tx ${hash})`)
  if (!receipt.contractAddress) throw new Error('deploy receipt has no contractAddress')
  return receipt.contractAddress
}

export interface DeployAndConfigureOpts {
  walletClient: viem.WalletClient
  publicClient: viem.PublicClient
  abi: viem.Abi
  bytecode: viem.Hex
  chips: viem.Hex
  houseKey: viem.Hex
  treasury: bigint
  fund: bigint
  /** gas-price buffer over the live price (bps; 20000 = 2x). */
  bufferBps?: bigint
}

export interface DeployAndConfigureResult {
  channel: viem.Hex
  fee: LegacyFee
  configure: ConfigureHouseResult
  verified: { owner: viem.Hex; houseKey: viem.Hex; housePool: bigint; chips: viem.Hex }
}

/**
 * Full path: resolve legacy fee once → deploy the patched HouseChannel → configureHouse with the
 * SAME legacy fee → read back owner/houseKey/housePool/chips for verification. Returns everything.
 */
export async function deployAndConfigureHouse(opts: DeployAndConfigureOpts): Promise<DeployAndConfigureResult> {
  const { walletClient, publicClient, abi, bytecode, chips, houseKey, treasury, fund, bufferBps } = opts
  if (treasury > 0n && fund > treasury) throw new Error(`fund (${fund}) exceeds treasury (${treasury})`)

  const fee = await resolveLegacyFee(publicClient, { bufferBps })

  const channel = await deployHouseChannel({ walletClient, publicClient, abi, bytecode, chips, fee })

  const configure = await configureHouse({
    walletClient, chips, channel, houseKey, treasury, fund, gasPrice: fee.gasPrice,
  })

  const read = async (functionName: 'owner' | 'houseKey' | 'chips') =>
    (await publicClient.readContract({ address: channel, abi: ownableAbi, functionName })) as viem.Hex
  const housePool = (await publicClient.readContract({ address: channel, abi: ownableAbi, functionName: 'housePool' })) as bigint

  return {
    channel,
    fee,
    configure,
    verified: { owner: await read('owner'), houseKey: await read('houseKey'), housePool, chips: await read('chips') },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI — dry-runs unless DEPLOY_EXECUTE=1. Never sends on import.
// ─────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  /* eslint-disable no-console */
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { mnemonicToAccount, privateKeyToAccount } = await import('viem/accounts')

  const RPC = process.env.RPC_URL ?? 'https://rpc.v4.testnet.pulsechain.com'
  const CHAIN_ID = Number(process.env.CHAIN_ID ?? 943)
  // the live 943 Chips (valve-owned games stack); its owner is the chip-faucet key, so set TREASURY=0
  // and fund from Chips the deployer already holds (or from MIGRATE_FROM below).
  const CHIPS = (process.env.CHIPS ?? '0x81f130c7d9Ff020F46f3B01918424173F8D5ca64') as viem.Hex
  const TREASURY = BigInt(process.env.TREASURY ?? 0n)
  const FUND = BigInt(process.env.FUND ?? 500_000n * 10n ** 18n)
  // optional: the retired HouseChannel whose idle pool the owner withdraws first (same owner key).
  const MIGRATE_FROM = process.env.MIGRATE_FROM as viem.Hex | undefined
  const EXECUTE = process.env.DEPLOY_EXECUTE === '1'

  // PRIVATE_KEY (valve_deployer) is owner AND house key — the single testnet identity. The older
  // MNEMONIC form keeps index 0 as owner and HOUSE_ACCOUNT_INDEX (default 1) as house signer.
  const pk = process.env.PRIVATE_KEY
  const mnemonic = process.env.MNEMONIC
  if (!pk && !mnemonic) throw new Error('set PRIVATE_KEY (valve_deployer) or MNEMONIC')
  const owner = pk
    ? privateKeyToAccount((pk.startsWith('0x') ? pk : `0x${pk}`) as viem.Hex)
    : mnemonicToAccount(mnemonic!)
  const houseKey = (process.env.HOUSE_KEY as viem.Hex | undefined)
    ?? (pk ? owner.address : mnemonicToAccount(mnemonic!, { addressIndex: Number(process.env.HOUSE_ACCOUNT_INDEX ?? 1) }).address)

  const chain = { id: CHAIN_ID, name: `chain-${CHAIN_ID}`, nativeCurrency: { name: 'PLS', symbol: 'PLS', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } } as const
  const publicClient = viem.createPublicClient({ chain, transport: viem.http(RPC) })
  const walletClient = viem.createWalletClient({ account: owner, chain, transport: viem.http(RPC) })

  // The FOUNDRY artifact (`forge build`): it targets shanghai. The hardhat default profile is cancun
  // and can emit MCOPY, which 943 and 369 (pre-Cancun) reject.
  const artifact = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../forge-out/HouseChannel.sol/HouseChannel.json'), 'utf8'))
  const bytecode = (artifact.bytecode.object ?? artifact.bytecode) as viem.Hex
  const fee = await resolveLegacyFee(publicClient)
  const balance = await publicClient.getBalance({ address: owner.address })
  const pool = MIGRATE_FROM
    ? (await publicClient.readContract({ address: MIGRATE_FROM, abi: ownableAbi, functionName: 'housePool' })) as bigint
    : 0n

  console.log('── deploy + configure HouseChannel ──')
  console.log('chain:', CHAIN_ID, RPC)
  console.log('owner/deployer:', owner.address, '| balance', viem.formatEther(balance), 'PLS')
  console.log('house key:', houseKey)
  console.log('chips (existing):', CHIPS)
  console.log('treasury mint:', viem.formatEther(TREASURY), 'CHIPS | fund pool:', viem.formatEther(FUND), 'CHIPS')
  if (MIGRATE_FROM) console.log('migrate idle pool from', MIGRATE_FROM, ':', viem.formatEther(pool), 'CHIPS')
  console.log('gas: legacy', viem.formatGwei(fee.gasPrice), 'gwei (base fee + tip)')
  console.log('bytecode size:', (bytecode.length - 2) / 2, 'bytes')

  if (!EXECUTE) {
    console.log('\nDRY RUN — nothing sent. Re-run with DEPLOY_EXECUTE=1 to broadcast.')
    return
  }

  console.log('\nEXECUTING…')
  if (MIGRATE_FROM && pool > 0n) {
    const hash = await walletClient.writeContract({
      address: MIGRATE_FROM, abi: withdrawAbi, functionName: 'withdrawHouse', args: [pool],
      account: owner, chain, gasPrice: fee.gasPrice, type: 'legacy',
    })
    const rcpt = await publicClient.waitForTransactionReceipt({ hash })
    if (rcpt.status !== 'success') throw new Error(`withdrawHouse reverted (tx ${hash})`)
    console.log('withdrew', viem.formatEther(pool), 'CHIPS from', MIGRATE_FROM, 'tx', hash)
  }
  const result = await deployAndConfigureHouse({
    walletClient, publicClient, abi: artifact.abi, bytecode,
    chips: CHIPS, houseKey, treasury: TREASURY, fund: FUND,
  })
  const block = (await publicClient.getTransactionReceipt({ hash: result.configure.setHouseKey })).blockNumber
  console.log('\n✅ deployed + configured')
  console.log('NEW HouseChannel:', result.channel, '| configured at block', block)
  console.log('verified owner:', result.verified.owner)
  console.log('verified houseKey:', result.verified.houseKey)
  console.log('verified housePool:', viem.formatEther(result.verified.housePool), 'CHIPS')
  console.log('verified chips:', result.verified.chips)
  console.log('\nUpdate the new address in:')
  console.log('  - games/web/src/config.ts (943 houseChannel)')
  console.log('  - games/house-service/src/liveConfig.ts (houseChannel)')
  console.log('  - deploy/games-indexer/ponder.config.ts (HOUSE_CHANNEL + HOUSE_CHANNEL_START_BLOCK)')
  /* eslint-enable no-console */
}

// run only when invoked directly (never on import)
const invokedDirectly = typeof require !== 'undefined' && require.main === module
if (invokedDirectly) {
  main().catch((e) => {
    // eslint-disable-next-line no-console
    console.error(e)
    process.exit(1)
  })
}
