import { describe, it, expect } from 'vitest'
import { hiddenPageReason, isMenuIcon, menuLinkRel, MENU_ICONS } from '../../shared/lib/menu-types'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

describe('hiddenPageReason()', () => {
  const page = { path: '/a', title: 'A', status: 'published', visibility: 'public' } as const
  it('says nothing for a page the site shows', () => {
    expect(hiddenPageReason(page)).toBeNull()
  })
  it('explains deleted, unpublished and non-public pages', () => {
    expect(hiddenPageReason(undefined)).toMatch(/deleted/)
    expect(hiddenPageReason({ ...page, status: 'draft' })).toMatch(/until published \(draft\)/)
    expect(hiddenPageReason({ ...page, visibility: 'members' })).toMatch(/isn't public/)
  })
})

describe('menuLinkRel()', () => {
  const base = { id: 'a', label: 'A', target: '_self' as const }
  it('gives nofollow/sponsored for an address, with noopener for a new tab', () => {
    expect(menuLinkRel({ ...base, type: 'url', url: 'https://x.example', rel: 'sponsored' })).toBe('sponsored')
    expect(menuLinkRel({ ...base, type: 'url', url: 'https://x.example', rel: 'nofollow', target: '_blank' })).toBe('nofollow noopener noreferrer')
  })
  it("leaves rel to NuxtLink when there's no choice, and ignores it on a page link", () => {
    expect(menuLinkRel({ ...base, type: 'url', url: 'https://x.example', target: '_blank' })).toBeUndefined()
    expect(menuLinkRel({ ...base, type: 'page', contentId: 'c', rel: 'nofollow' })).toBeUndefined()
  })
})

describe('MENU_ICONS', () => {
  it('only names icons the installed Lucide set has', () => {
    const lucide = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('@iconify-json/lucide/icons.json'), 'utf8')) as { icons: Record<string, unknown>; aliases?: Record<string, unknown> }
    expect(MENU_ICONS.filter(n => !lucide.icons[n] && !lucide.aliases?.[n])).toEqual([])
    expect(isMenuIcon('phone')).toBe(true)
    expect(isMenuIcon('skull')).toBe(false)
  })
})
