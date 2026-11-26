import { describe, it, expect } from 'vitest'
import { parseDirectVideoUrl } from '../../../../packages/canvas/src/utils/video-url'

describe('parseDirectVideoUrl', () => {
  it('accepts site-relative and https direct video URLs', () => {
    expect(parseDirectVideoUrl('/_nuxflow/media/demo.mp4')).toBe('/_nuxflow/media/demo.mp4')
    expect(parseDirectVideoUrl('https://cdn.example.com/videos/intro.webm?v=1')).toBe('https://cdn.example.com/videos/intro.webm?v=1')
    expect(parseDirectVideoUrl('https://r2.example.com/clip.MOV#t=5')).toBe('https://r2.example.com/clip.MOV#t=5')
  })

  it('rejects non-video extensions, protocol-relative URLs, and unsafe schemes', () => {
    expect(parseDirectVideoUrl('https://youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull()
    expect(parseDirectVideoUrl('/_nuxflow/media/photo.jpg')).toBeNull()
    expect(parseDirectVideoUrl('//evil.example/video.mp4')).toBeNull()
    expect(parseDirectVideoUrl('javascript:alert(1)//.mp4')).toBeNull()
    expect(parseDirectVideoUrl('data:video/mp4;base64,AAAA')).toBeNull()
    expect(parseDirectVideoUrl('')).toBeNull()
    expect(parseDirectVideoUrl(null)).toBeNull()
  })
})
