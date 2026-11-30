import { describe, it, expect } from 'vitest'
import { inspectBackupSummary } from '../../shared/lib/backup-inspect'

describe('inspectBackupSummary', () => {
  it('returns present sections and counts for a full backup', () => {
    const summary = inspectBackupSummary({
      site: { name: 'My Site', locale: 'en', timezone: 'UTC' },
      content: [{ slug: 'home' }, { slug: 'about' }],
      taxonomies: [{ slug: 'category' }],
      menus: [{ name: 'Main' }, { name: 'Footer' }],
      forms: [{ slug: 'contact' }],
      redirects: [{ from: '/old' }],
      settings: { 'seo.title': 'My Site' },
      themes: [{ name: 'Theme' }],
      plugins: [{ id: 'my-plugin' }],
      users: [{ email: 'a@example.com' }],
      membershipTiers: [{ name: 'Pro' }],
      classPasses: [{ name: '5-pack' }],
      media: [{ filename: 'a.jpg' }, { filename: 'b.jpg' }, { filename: 'c.jpg' }],
    })

    expect(summary.presentSections).toEqual([
      'content',
      'taxonomies',
      'menus',
      'forms',
      'redirects',
      'settings',
      'site',
      'themes',
      'plugins',
      'users',
      'membershipTiers',
    ])
    expect(summary.userCount).toBe(1)
    expect(summary.counts).toContain('2 content items')
    expect(summary.counts).toContain('1 taxonomy')
    expect(summary.counts).toContain('2 menus')
    expect(summary.counts).toContain('3 media files')
  })

  it('handles partial and empty backups cleanly', () => {
    const partial = inspectBackupSummary({
      content: [{ slug: 'only-page' }],
      menus: [],
      settings: {},
    })
    expect(partial.presentSections).toEqual(['content'])
    expect(partial.counts).toEqual(['1 content item'])
    expect(partial.userCount).toBe(0)

    const empty = inspectBackupSummary({})
    expect(empty.presentSections).toEqual([])
    expect(empty.counts).toEqual([])
    expect(empty.userCount).toBe(0)
  })
})
