import { describe, it, expect } from 'vitest'
import {
  EDITOR_BACKUP_MAX_AGE_MS,
  backupDiffers,
  clearEditorBackup,
  editorBackupKey,
  readEditorBackup,
  writeEditorBackup,
} from '../../app/utils/editor-backup'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: k => map.get(k) ?? null,
    key: i => [...map.keys()][i] ?? null,
    removeItem: (k) => { map.delete(k) },
    setItem: (k, v) => { map.set(k, String(v)) },
  }
}

describe('editor backup (audit F2)', () => {
  it('keys a new item by its type and a saved one by its id', () => {
    expect(editorBackupKey('a.test', 'new', 'post')).toBe('nuxflow:editor-backup:a.test:new:post')
    expect(editorBackupKey('a.test', '01ABC', 'post')).toBe('nuxflow:editor-backup:a.test:01ABC')
  })

  it('keeps the form without the page password, and reads it back', () => {
    const s = memoryStorage()
    writeEditorBackup(s, 'k', { title: 'Hello', pagePassword: 'secret', hasPassword: true }, 3, 1000)
    expect(s.getItem('k')).not.toContain('secret')
    expect(readEditorBackup(s, 'k', 2000)).toEqual({ savedAt: 1000, baseVersion: 3, form: { title: 'Hello' } })
    clearEditorBackup(s, 'k')
    expect(readEditorBackup(s, 'k')).toBeNull()
  })

  it('throws away a copy that is too old or unreadable', () => {
    const s = memoryStorage()
    writeEditorBackup(s, 'old', { title: 'x' }, null, 0)
    expect(readEditorBackup(s, 'old', EDITOR_BACKUP_MAX_AGE_MS + 1)).toBeNull()
    expect(s.getItem('old')).toBeNull()
    s.setItem('bad', '{not json')
    expect(readEditorBackup(s, 'bad')).toBeNull()
    expect(s.getItem('bad')).toBeNull()
  })

  it('ignores a full storage', () => {
    const s = memoryStorage()
    s.setItem = () => { throw new Error('QuotaExceededError') }
    expect(() => writeEditorBackup(s, 'k', { title: 'x' }, null)).not.toThrow()
  })

  it('tells whether the copy holds anything the form does not', () => {
    const backup = { savedAt: 1, baseVersion: 1, form: { title: 'A', content: { type: 'doc' } } }
    expect(backupDiffers(backup, { title: 'A', content: { type: 'doc' }, pagePassword: 'x' })).toBe(false)
    expect(backupDiffers(backup, { title: 'B', content: { type: 'doc' } })).toBe(true)
  })
})
