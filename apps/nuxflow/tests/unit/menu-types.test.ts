import { describe, it, expect } from 'vitest'
import { hiddenPageReason, isMenuIcon, menuForVisitor, menuLinkRel, menuNeedsMembership, MENU_ICONS, type MenuItem } from '../../shared/lib/menu-types'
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

describe('menuForVisitor()', () => {
  const link = (id: string, show?: MenuItem['show']) => ({ id, label: id, type: 'url' as const, url: `/${id}`, target: '_self' as const, ...(show && { show }) })
  const items: MenuItem[] = [
    { ...link('home'), children: [] },
    { ...link('join', 'signed-out'), children: [] },
    { ...link('account', 'signed-in'), children: [] },
    { id: 'club', label: 'Club', type: 'heading', target: '_self', children: [link('videos', 'members'), link('faq')] },
    { id: 'extras', label: 'Extras', type: 'heading', target: '_self', children: [link('library', 'members')] },
  ]
  const ids = (v: Parameters<typeof menuForVisitor>[1]) => menuForVisitor(items, v).map(i => [i.id, ...i.children.map(c => c.id)].join('>'))

  it('shows only the items for everyone while the visitor is unknown (server render)', () => {
    expect(ids(null)).toEqual(['home', 'club>faq'])
  })
  it('signed out, signed in, member', () => {
    expect(ids({ signedIn: false, member: false })).toEqual(['home', 'join', 'club>faq'])
    expect(ids({ signedIn: true, member: false })).toEqual(['home', 'account', 'club>faq'])
    expect(ids({ signedIn: true, member: true })).toEqual(['home', 'account', 'club>videos>faq', 'extras>library'])
  })
  it('knows when membership needs looking up', () => {
    expect(menuNeedsMembership(items)).toBe(true)
    expect(menuNeedsMembership(items.slice(0, 3))).toBe(false)
  })
})
