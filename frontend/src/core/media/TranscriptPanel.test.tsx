import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import i18n from '../../i18n'
import { TranscriptPanel } from './TranscriptPanel'

describe('TranscriptPanel no-speech state', () => {
  it('shows a "no audible speech" note and hides the segment list', () => {
    render(<TranscriptPanel segments={[]} noSpeech />)

    expect(screen.getByText(/no audible speech/i)).toBeInTheDocument()
    // The jump hint belongs to the segment list, which must not render here.
    expect(screen.queryByText(/click to jump/i)).not.toBeInTheDocument()
  })

  it('does not show the no-speech note for a normal transcript', () => {
    render(
      <TranscriptPanel
        segments={[{ start: 0, end: 1, text: 'やあ', confidence: 1 }]}
      />
    )

    expect(screen.queryByText(/no audible speech/i)).not.toBeInTheDocument()
  })
})

describe('TranscriptPanel not-saved note (AI-7)', () => {
  // jsdom has no Element.scrollTo; the open panel centres the active line with it.
  beforeAll(() => { Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo })
  afterAll(() => { delete (Element.prototype as { scrollTo?: unknown }).scrollTo })

  const segments = [{ start: 0, end: 1, text: 'やあ 🌸', confidence: 1 }]
  const note = () => screen.queryByText(i18n.t('transcription.notSaved'))

  it('shows beside the transcript, open or closed, as a note and not an alert', () => {
    const { rerender } = render(<TranscriptPanel key="closed" segments={segments} notSaved />)
    expect(note()).toBeInTheDocument()
    rerender(<TranscriptPanel key="open" segments={segments} notSaved defaultExpanded />)
    expect(note()).toBeInTheDocument()
    expect(screen.getByText('やあ 🌸')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows with the "no speech" note too', () => {
    render(<TranscriptPanel segments={[]} noSpeech notSaved />)
    expect(screen.getByText(/no audible speech/i)).toBeInTheDocument()
    expect(note()).toBeInTheDocument()
  })

  it('is absent for a saved transcript', () => {
    render(<TranscriptPanel segments={segments} />)
    expect(note()).toBeNull()
  })
})
