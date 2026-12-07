import { describe, it, expect } from 'vitest'
import {
  derivePetitionId,
  legacyPetitionId,
  isValidPetitionId,
  encodePetition,
  decodePetition,
  type Petition,
} from './descriptor.js'

const salt = ('0x' + '11'.repeat(32)) as `0x${string}`
const creator = '0x1111111111111111111111111111111111111111'
const fields = { statement: 'Save the park', creator, salt, chainId: 369 } as const

const petitionOn = (chainId: number, id = derivePetitionId({ ...fields, chainId })): Petition => ({
  ...fields,
  chainId,
  id,
  createdAt: 1730000000,
})

describe('descriptor', () => {
  it('petitionId is deterministic and binds inputs', () => {
    const a = derivePetitionId(fields)
    const b = derivePetitionId(fields)
    const c = derivePetitionId({ ...fields, salt: ('0x' + '22'.repeat(32)) as `0x${string}` })
    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
  })

  it('petitionId binds the chain', () => {
    expect(derivePetitionId({ ...fields, chainId: 369 })).not.toEqual(derivePetitionId({ ...fields, chainId: 943 }))
    expect(derivePetitionId(fields)).not.toEqual(legacyPetitionId(fields))
  })

  it('accepts a chain-bound id on any chain', () => {
    expect(isValidPetitionId(petitionOn(369))).toBe(true)
    expect(isValidPetitionId(petitionOn(943))).toBe(true)
  })

  it('rejects a copy whose chainId does not match its id', () => {
    const copy = { ...petitionOn(943), chainId: 369 }
    expect(isValidPetitionId(copy)).toBe(false)
  })

  it('accepts a legacy (chainless) id on 943 only', () => {
    const legacy = legacyPetitionId(fields)
    expect(isValidPetitionId(petitionOn(943, legacy))).toBe(true)
    expect(isValidPetitionId(petitionOn(369, legacy))).toBe(false)
  })

  it('descriptor round-trips', () => {
    const p = petitionOn(369)
    expect(decodePetition(encodePetition(p))).toEqual(p)
  })
})
