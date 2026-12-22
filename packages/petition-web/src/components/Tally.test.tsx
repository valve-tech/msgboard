import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Tally } from './Tally.js'

const settledText = (settledCount: number | null | undefined): string => {
  const { unmount } = render(<Tally capturedCount={2} verifiedCount={1} settledCount={settledCount} />)
  const text = screen.getByText(/settled/).closest('.mrow')?.querySelector('dd')?.textContent ?? ''
  unmount()
  return text
}

describe('Tally settled count', () => {
  it('shows loading while the indexer has not answered', () => expect(settledText(undefined)).toBe('loading'))
  it('shows unknown when the indexer could not say', () => expect(settledText(null)).toBe('unknown'))
  it('shows a real zero', () => expect(settledText(0)).toBe('0'))
  it('shows the count', () => expect(settledText(3)).toBe('3'))
})
