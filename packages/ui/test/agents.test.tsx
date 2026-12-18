import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { Agents } from '../src/components/Agents'
import { McpDocs } from '../src/pages/McpDocs'

beforeEach(cleanup)

const note = (text: string) => screen.getByText(text).closest('li')!.className

describe('Agents', () => {
  it('pins the note on the board when the visitor asks the agent to post', () => {
    render(<Agents />)
    expect(screen.getByText('read_board')).toBeTruthy()
    expect(note('Moved to 7pm, same place.')).toContain('invisible')

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    expect(screen.getByText('post_message')).toBeTruthy()
    expect(note('Moved to 7pm, same place.')).not.toContain('invisible')
  })
})

describe('McpDocs', () => {
  it('renders the README and the example', () => {
    const { container } = render(<McpDocs />)
    expect(container.querySelector('#settings')).toBeTruthy()
    expect(container.querySelector('pre.shiki')).toBeTruthy()
    expect(screen.getByText('The board')).toBeTruthy()
  })
})
