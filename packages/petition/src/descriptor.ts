import { type Hex, decodeAbiParameters, encodeAbiParameters, keccak256 } from 'viem'

/**
 * A petition descriptor — the single source of truth shared by creators, signers,
 * and readers. Field order matches PETITION_ABI.
 */
export interface Petition {
  /** The petition id (bytes32) — see derivePetitionId. */
  id: Hex
  /** The petition's human-readable statement. */
  statement: string
  /** The petition creator's address. */
  creator: Hex
  /** Unix timestamp (seconds) the petition was created. */
  createdAt: number
  /** The chain the petition is scoped to. */
  chainId: number
  /** Random salt used to derive `id`, disambiguating identical (statement, creator) pairs. */
  salt: Hex
}

/**
 * Canonical ABI tuple — ORDER IS LAW. Both readers and downstream consumers decode
 * against this exact sequence:
 * (bytes32 id, string statement, address creator, uint64 createdAt, uint32 chainId, bytes32 salt)
 */
export const PETITION_ABI = [
  { name: 'id', type: 'bytes32' },
  { name: 'statement', type: 'string' },
  { name: 'creator', type: 'address' },
  { name: 'createdAt', type: 'uint64' },
  { name: 'chainId', type: 'uint32' },
  { name: 'salt', type: 'bytes32' },
] as const

/** The id inputs: every descriptor field except `id` and `createdAt`. */
export type PetitionIdInput = Pick<Petition, 'statement' | 'creator' | 'salt' | 'chainId'>

/**
 * Derives a petition's id:
 * `keccak256(encodeAbiParameters([string,address,bytes32,uint32], [statement, creator, salt, chainId]))`.
 * Binds the chain, so the same (statement, creator, salt) gets a different id on each chain.
 */
export function derivePetitionId({ statement, creator, salt, chainId }: PetitionIdInput): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint32' }],
      [statement, creator, salt, chainId],
    ),
  )
}

/**
 * The first id scheme, without the chain. Petitions posted on 943 before 2026-12-07 carry it, and
 * their board signatures and on-chain `Signed` events use it, so readers still accept it there.
 */
export function legacyPetitionId({ statement, creator, salt }: PetitionIdInput): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'address' }, { type: 'bytes32' }],
      [statement, creator, salt],
    ),
  )
}

/** Chains that had petitions before the id bound the chain. 369 had none. */
const LEGACY_ID_CHAINS = new Set([943])

/**
 * True if `p.id` is the id its own fields derive. Readers drop a descriptor that fails: it is a
 * copy whose fields (most often its chainId) do not match its id.
 */
export function isValidPetitionId(p: Petition): boolean {
  const id = p.id.toLowerCase()
  try {
    if (derivePetitionId(p).toLowerCase() === id) return true
    return LEGACY_ID_CHAINS.has(p.chainId) && legacyPetitionId(p).toLowerCase() === id
  } catch {
    return false // a field viem refuses to encode
  }
}

/** ABI-encodes a Petition into the canonical tuple. */
export function encodePetition(p: Petition): Hex {
  return encodeAbiParameters(PETITION_ABI, [
    p.id,
    p.statement,
    p.creator,
    BigInt(p.createdAt),
    p.chainId,
    p.salt,
  ])
}

/**
 * ABI-decodes the canonical tuple into a Petition.
 * @throws (via viem) on malformed / undecodable input.
 */
export function decodePetition(data: Hex): Petition {
  const [id, statement, creator, createdAt, chainId, salt] = decodeAbiParameters(
    PETITION_ABI,
    data,
  )
  return {
    id,
    statement,
    creator,
    createdAt: Number(createdAt),
    chainId: Number(chainId),
    salt,
  }
}
