import { describe, it, expect } from 'vitest'
import { chatSegments } from '../../app/utils/chat-text'

describe('chatSegments (QA GAP-017)', () => {
  it('turns **bold**, headings and bullets into plain segments', () => {
    expect(chatSegments('We open at **9am** daily.')).toEqual([
      { text: 'We open at ', bold: false },
      { text: '9am', bold: true },
      { text: ' daily.', bold: false },
    ])
    expect(chatSegments('### Prices\n* Small `£5`\n- Large')).toEqual([
      { text: 'Prices', bold: true },
      { text: '\n• Small £5\n• Large', bold: false },
    ])
  })
  it('keeps anything that looks like HTML as text', () => {
    expect(chatSegments('<b>hi</b>')).toEqual([{ text: '<b>hi</b>', bold: false }])
  })
  it('leaves an unfinished ** (mid-stream) alone', () => {
    expect(chatSegments('Open at **9')).toEqual([{ text: 'Open at **9', bold: false }])
  })
})
