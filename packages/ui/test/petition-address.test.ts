import { afterEach, describe, expect, it, vi } from 'vitest'
import { deployments } from '@msgboard/petition'

// The production image sets VITE_PETITION_ADDR_* to "" when no build arg is passed
// (Dockerfile `ENV X=$ARG`). An empty value must fall through to the deployments map.
describe('petitionAddressFor', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('falls back to the deployments map when the build variable is an empty string', async () => {
    vi.stubEnv('VITE_PETITION_ADDR_943', '')
    vi.stubEnv('VITE_PETITION_ADDR_369', '')
    const { petitionAddressFor } = await import('../src/components/Petitions')
    expect(petitionAddressFor(943)).toBe(deployments[943].address)
    expect(petitionAddressFor(369)).toBe(deployments[369].address)
  })

  it('prefers a non-empty build variable, and returns null on a chain with no verifier', async () => {
    const override = '0x' + '11'.repeat(20)
    vi.stubEnv('VITE_PETITION_ADDR_943', override)
    const { petitionAddressFor } = await import('../src/components/Petitions')
    expect(petitionAddressFor(943)).toBe(override)
    expect(petitionAddressFor(1)).toBeNull()
  })
})
