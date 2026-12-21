import type { Editor } from '@tiptap/vue-3'
import { deriveImageAltText } from '#shared/lib/editor-helpers'

/**
 * Images pasted or dropped into the rich-text editor are uploaded to the media library and
 * inserted by URL. Base64 images are switched off in the editor (`allowBase64: false`), so a
 * pasted screenshot or a Word/Google Docs paste with embedded pictures can never put the
 * image itself into the post (and so into the database).
 *
 * Takes the editor as a getter: the paste and drop handlers are set up before `useEditor()`
 * returns.
 */
export function useEditorImageUpload(getEditor: () => Editor | undefined) {
  const { run } = useAdminAction()

  function imageFilesOf(data: DataTransfer | null | undefined): File[] {
    return Array.from(data?.files ?? []).filter(f => f.type.startsWith('image/'))
  }

  async function uploadAndInsertImages(files: File[], pos?: number) {
    for (const file of files) {
      const fd = new FormData()
      fd.append('file', file)
      const result = await run(
        () => $fetch<{ url: string }>('/api/v1/media/upload', { method: 'POST', body: fd }),
        { errorTitle: `Couldn't upload ${file.name || 'the image'}` },
      )
      const editor = getEditor()
      if (!result || !editor) continue
      const image = {
        type: 'image',
        attrs: {
          src: result.url,
          alt: deriveImageAltText(file.name),
          caption: '',
          size: 'full',
          align: 'center',
        },
      }
      if (pos !== undefined) editor.chain().focus().insertContentAt(pos, image).run()
      else editor.chain().focus().insertContent(image).run()
      // Select the newly inserted image so its properties bar (alt text, caption, size, align) opens immediately.
      const nodePos = Math.max(0, editor.state.selection.from - 1)
      if (editor.state.doc.nodeAt(nodePos)?.type.name === 'image') {
        editor.commands.setNodeSelection(nodePos)
      }
    }
  }

  return { imageFilesOf, uploadAndInsertImages }
}
