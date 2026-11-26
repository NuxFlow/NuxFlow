import { Node } from '@tiptap/vue-3'
import { parseDirectVideoUrl, parseVideoUrl, videoEmbedUrl } from '@nuxflow/canvas/video'

/**
 * A video in a post: YouTube, Vimeo, Cloudflare Stream, or a direct/self-hosted video file
 * (`.mp4`, `.webm`, `.ogg`, `.mov`), stored as a `video` node (`url`, `caption`, `aspectRatio`)
 * and rendered on the public page by render-tiptap.ts.
 */
export const VideoNode = Node.create({
  name: 'video',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      url: { default: '' },
      caption: { default: '' },
      aspectRatio: { default: '16:9' },
    }
  },

  parseHTML() {
    return [{
      tag: 'figure[data-video-url]',
      getAttrs: el => ({
        url: el.getAttribute('data-video-url') ?? '',
        caption: el.getAttribute('data-caption') ?? '',
        aspectRatio: el.getAttribute('data-aspect-ratio') ?? '16:9',
      }),
    }]
  },

  renderHTML({ node }) {
    const url = String(node.attrs.url ?? '')
    const caption = String(node.attrs.caption ?? '')
    const ratio = String(node.attrs.aspectRatio ?? '16:9')
    const ref = parseVideoUrl(url)
    const direct = !ref ? parseDirectVideoUrl(url) : null
    const box = { class: 'nux-editor-video-frame', style: `aspect-ratio:${ratio.replace(':', '/')}` }
    let player: unknown[]
    if (ref && ref.provider !== 'stream') {
      player = ['div', box, ['iframe', { src: videoEmbedUrl(ref), allowfullscreen: 'true', loading: 'lazy' }]]
    }
    else if (direct) {
      player = ['div', box, ['video', { src: direct, controls: 'true', preload: 'metadata', style: 'width:100%;height:100%' }]]
    }
    else {
      player = ['div', { ...box, class: `${box.class} nux-editor-video-placeholder` }, ref ? 'Cloudflare Stream video — plays on the published page' : 'Not a recognised video link']
    }
    return [
      'figure',
      { 'class': 'nux-editor-video', 'data-video-url': url, 'data-caption': caption, 'data-aspect-ratio': ratio },
      player,
      ...(caption ? [['figcaption', {}, caption]] : []),
    ]
  },
})
