/**
 * Unit tests for the Vue app's pure utilities (app/utils/*).
 *
 * admin-nav.ts is presentation-only, but CLAUDE.md requires each section's minRole to
 * match its server route's real minimum — so beyond the logic tests, a drift test reads
 * the guard straight out of each section's backing server route and fails if they diverge
 * (hiding a section a role can use, or showing one that will just 403).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ADMIN_NAV, ADMIN_NAV_GROUPS, SUPER_ADMIN_NAV, activeNavTo, switchedOffFeature, canAccessNavItem, findNavRule, groupNavItems, isNavItemEnabled, isOutsidePlan, isTeamRole, navGroupOf, roleAtLeast, type Role } from '../../app/utils/admin-nav'
import { DEFAULT_SITE_FEATURES, intersectSiteFeatures, parsePlanAllowedFeatures, parseSiteFeatures } from '../../shared/lib/site-features'
import { safeNextPath } from '../../app/composables/useAccounts'
import { evaluateArithmeticExpression } from '../../app/utils/safe-math'
import { formatBytes, formatDuration, formatPrice } from '../../app/utils/format'
import { getErrorMessage, isSessionNotFresh } from '../../app/utils/errors'

const ALL_ROLES: Role[] = ['viewer', 'member', 'author', 'editor', 'admin', 'super_admin']

describe('admin-nav', () => {
  it('ranks roles', () => {
    expect(roleAtLeast('admin', 'editor')).toBe(true)
    expect(roleAtLeast('editor', 'admin')).toBe(false)
    expect(roleAtLeast('member', 'viewer')).toBe(true)
    expect(roleAtLeast(null, 'viewer')).toBe(false)
    expect(roleAtLeast(undefined, 'viewer')).toBe(false)
  })

  it('opens Orders to editors only when the shop lets them handle orders', () => {
    const orders = findNavRule('/admin/orders/slip')!
    expect(orders.to).toBe('/admin/orders')
    expect(canAccessNavItem(orders, { role: 'editor', isSuperAdmin: false })).toBe(false)
    expect(canAccessNavItem(orders, { role: 'editor', isSuperAdmin: false, orders: true })).toBe(true)
    expect(canAccessNavItem(orders, { role: 'admin', isSuperAdmin: false })).toBe(true)
    expect(canAccessNavItem(orders, { role: 'member', isSuperAdmin: false, orders: true })).toBe(false)
  })

  it('gates super-admin items on isSuperAdmin alone, not on role', () => {
    const sites = SUPER_ADMIN_NAV[0]!
    expect(canAccessNavItem(sites, { role: 'super_admin', isSuperAdmin: false })).toBe(false)
    expect(canAccessNavItem(sites, { role: 'viewer', isSuperAdmin: true })).toBe(true)
    expect(canAccessNavItem(sites, null)).toBe(false)
  })

  it('hides Customers, Plans and Usage unless the hosting-platform switch is on', () => {
    const customers = findNavRule('/admin/super/customers')!
    const plans = findNavRule('/admin/super/plans')!
    const usage = findNavRule('/admin/super/usage/site-1')!
    for (const item of [customers, plans, usage]) {
      expect(canAccessNavItem(item, { role: 'super_admin', isSuperAdmin: true })).toBe(false)
      expect(canAccessNavItem(item, { role: 'super_admin', isSuperAdmin: true, hostingPlatform: true })).toBe(true)
      expect(canAccessNavItem(item, { role: 'admin', isSuperAdmin: false, hostingPlatform: true })).toBe(false)
    }
    expect(canAccessNavItem(findNavRule('/admin/super/platform')!, { role: 'super_admin', isSuperAdmin: true })).toBe(true)
  })

  it('shows a user with no role on the site nothing', () => {
    for (const item of ADMIN_NAV) expect(canAccessNavItem(item, { role: null, isSuperAdmin: false })).toBe(false)
  })

  it('shows a member (site visitor, not team) nothing, although member ranks above viewer', () => {
    for (const item of ADMIN_NAV) expect(canAccessNavItem(item, { role: 'member', isSuperAdmin: false })).toBe(false)
    expect(isTeamRole('member')).toBe(false)
    expect(isTeamRole('viewer')).toBe(true)
  })

  it('matches the longest nav prefix for a path', () => {
    expect(findNavRule('/admin/content/generate')?.label).toBe('Generate with AI')
    expect(findNavRule('/admin/content/01ABC')?.label).toBe('All content')
    expect(findNavRule('/admin/media/videos/x')?.label).toBe('Videos')
    expect(findNavRule('/admin')?.label).toBe('Dashboard')
    expect(findNavRule('/admin/contentious')?.label).toBe('Dashboard')
    expect(findNavRule('/admin/super/database')?.superAdminOnly).toBe(true)
    expect(findNavRule('/elsewhere')).toBeUndefined()
  })

  // Rows in the sidebar for a role, a group counted as one row.
  function rowsFor(role: Role, isSuperAdmin = false) {
    const visible = (items: typeof ADMIN_NAV) => items.filter(i => !i.hidden && canAccessNavItem(i, { role, isSuperAdmin, hostingPlatform: true }))
    return groupNavItems([...visible(ADMIN_NAV), ...visible(SUPER_ADMIN_NAV)])
  }

  it('groups the menu in order, with nothing lost or repeated', () => {
    const entries = groupNavItems(ADMIN_NAV.filter(i => !i.hidden))
    expect(entries.map(e => (e.kind === 'group' ? e.label : e.item.label))).toEqual([
      'Dashboard', 'Analytics', 'Content', 'Media', 'Audience', 'Sales', 'Site', 'Administration',
    ])
    const flattened = entries.flatMap(e => (e.kind === 'group' ? e.items : [e.item]))
    expect(flattened.map(i => i.to)).toEqual(ADMIN_NAV.filter(i => !i.hidden).map(i => i.to))
  })

  it('shows each role a short menu holding only what it can use', () => {
    expect(rowsFor('viewer')).toHaveLength(3)
    expect(rowsFor('author')).toHaveLength(4)
    expect(rowsFor('editor')).toHaveLength(8)
    expect(rowsFor('admin')).toHaveLength(8)
    expect(rowsFor('super_admin', true)).toHaveLength(9)
    expect(rowsFor('author').map(e => (e.kind === 'group' ? e.label : e.item.label))).toEqual(['Dashboard', 'Content', 'Media', 'API keys'])
  })

  it('turns a group with one visible link into that link', () => {
    const [only, ...rest] = groupNavItems([{ label: 'Inbox', to: '/admin/inbox', icon: 'x', group: 'audience' }])
    expect(rest).toEqual([])
    expect(only).toMatchObject({ kind: 'link', item: { label: 'Inbox' } })
  })

  it('lights exactly one link per page: a sub-page does not also light its parent', () => {
    expect(activeNavTo('/admin/media')).toBe('/admin/media')
    expect(activeNavTo('/admin/media/videos')).toBe('/admin/media/videos')
    expect(activeNavTo('/admin/content/generate')).toBe('/admin/content/generate')
    expect(activeNavTo('/admin/content')).toBe('/admin/content')
    expect(activeNavTo('/admin/super/sites/new')).toBe('/admin/super/sites')
  })

  it('lights Posts or Events for that content type, listed or being edited', () => {
    expect(activeNavTo('/admin/content', 'post')).toBe('/admin/content?type=post')
    expect(activeNavTo('/admin/content/01ABC', 'post')).toBe('/admin/content?type=post')
    expect(activeNavTo('/admin/content/new', 'event')).toBe('/admin/content?type=event')
    expect(activeNavTo('/admin/content/abc', 'product')).toBe('/admin/content?type=product')
    expect(activeNavTo('/admin/content/abc', 'recipe')).toBe('/admin/content')
    expect(activeNavTo('/admin/content/01ABC', 'page')).toBe('/admin/content')
    expect(activeNavTo('/admin/content/generate', 'post')).toBe('/admin/content/generate')
  })

  it('lights nothing in the editor until it knows the type', () => {
    expect(activeNavTo('/admin/content/01ABC')).toBeUndefined()
    expect(activeNavTo('/admin/content/01ABC', null)).toBeUndefined()
    expect(activeNavTo('/admin/content')).toBe('/admin/content')
  })

  it('lights the parent link on a page that is not in the menu', () => {
    // An event's attendee list sits under Bookings, which is in the menu itself.
    expect(activeNavTo('/admin/events/01ABC')).toBe('/admin/events')
    expect(activeNavTo('/admin/inbox/mailboxes')).toBe('/admin/inbox')
    expect(navGroupOf(activeNavTo('/admin/inbox/mailboxes'))).toBe('audience')
    for (const item of ADMIN_NAV.filter(i => i.highlights)) {
      expect(ADMIN_NAV.find(i => i.to === item.highlights && !i.hidden), item.label).toBeDefined()
    }
  })

  it('names the switched-off module of a page opened by address', () => {
    expect(switchedOffFeature('/admin/calendar', { features: { events: false } })).toBe('events')
    expect(switchedOffFeature('/admin/calendar', { features: { events: true } })).toBeNull()
    expect(switchedOffFeature('/admin/calendar', { features: {} })).toBeNull()
    expect(switchedOffFeature('/admin/media', { features: { events: false } })).toBeNull()
  })

  it('lights nothing rather than the Dashboard on a page outside the menu', () => {
    expect(activeNavTo('/admin')).toBe('/admin')
    expect(activeNavTo('/admin/forbidden')).toBeUndefined()
    expect(activeNavTo('/elsewhere')).toBeUndefined()
  })

  it('has a label for every group in use', () => {
    for (const item of [...ADMIN_NAV, ...SUPER_ADMIN_NAV]) {
      if (item.group) expect(ADMIN_NAV_GROUPS[item.group].label, item.label).toBeTruthy()
    }
  })

  // Each nav section → the server route its page can't work without.
  const BACKING_ROUTE: Record<string, string> = {
    '/admin/content/generate': 'server/api/v1/ai/generate/index.post.ts',
    '/admin/calendar': 'server/api/v1/content/calendar.get.ts',
    // The GET stays open to authors (the editor's term picker); the page itself manages
    // taxonomies, so its floor is the create route's.
    '/admin/taxonomies': 'server/api/v1/taxonomies/index.post.ts',
    '/admin/comments': 'server/api/v1/comments/index.get.ts',
    // The GET is open to any team role, but the page only manages menus, so its floor is
    // the create route's.
    '/admin/menus': 'server/api/v1/menus/index.post.ts',
    '/admin/media': 'server/api/v1/media/index.get.ts',
    '/admin/media/videos': 'server/api/v1/media/video/configured.get.ts',
    '/admin/forms': 'server/api/v1/forms/index.get.ts',
    '/admin/users': 'server/api/v1/users/index.get.ts',
    // The tier list (GET) is author+ for the editor's access picker; managing tiers is admin.
    '/admin/memberships': 'server/api/v1/memberships/index.post.ts',
    '/admin/themes': 'server/api/v1/themes/index.get.ts',
    '/admin/plugins': 'server/api/v1/dynamic-plugins/index.get.ts',
    '/admin/import': 'server/api/v1/import/wordpress/items.post.ts',
    '/admin/settings/webhooks': 'server/api/v1/webhooks/index.get.ts',
    '/admin/settings/audit-log': 'server/api/v1/audit-log.get.ts',
    '/admin/features': 'server/api/v1/settings/index.get.ts',
    '/admin/settings': 'server/api/v1/settings/index.get.ts',
    '/admin/super/sites': 'server/api/v1/admin/sites/index.get.ts',
    '/admin/super/customers': 'server/api/v1/admin/customers/index.get.ts',
    '/admin/super/database': 'server/api/v1/admin/db-stats.get.ts',
    '/admin/super/usage': 'server/api/v1/admin/usage/index.get.ts',
    '/admin/super/plans': 'server/api/v1/admin/plans/index.get.ts',
  }

  function serverMinimum(file: string): { role: Role } | { superAdmin: true } {
    const src = readFileSync(resolve(import.meta.dirname, '../..', file), 'utf8')
    if (/requireSuperAdmin\(event\)/.test(src)) return { superAdmin: true }
    const m = src.match(/requireRole(?:OrApiKey)?\(event, '([a-z_]+)'/)
    if (m) return { role: m[1] as Role }
    if (/requireAuth\(event\)/.test(src)) return { role: 'viewer' }
    throw new Error(`No recognised guard in ${file}`)
  }

  it.each(Object.entries(BACKING_ROUTE))('%s matches the server guard in its backing route', (to, file) => {
    const item = [...ADMIN_NAV, ...SUPER_ADMIN_NAV].find(i => i.to === to)
    expect(item, `nav item ${to}`).toBeDefined()
    const server = serverMinimum(file)
    if ('superAdmin' in server) {
      expect(item!.superAdminOnly).toBe(true)
      return
    }
    const clientMin = item!.minRole ?? 'viewer'
    // Same effective gate for every role, rather than string equality (viewer ≡ no minRole).
    for (const role of ALL_ROLES) {
      expect(roleAtLeast(role, clientMin), `${role} on ${to}`).toBe(roleAtLeast(role, server.role))
    }
  })

  it('hides optional feature items when their module is turned off, without breaking access checks', () => {
    const shop = findNavRule('/admin/shop')!
    const chatbot = findNavRule('/admin/chatbot')!
    const settings = findNavRule('/admin/settings')!
    expect(isNavItemEnabled(shop, null)).toBe(true)
    expect(isNavItemEnabled(shop, { features: { shop: false } })).toBe(false)
    expect(isNavItemEnabled(chatbot, { features: { chatbot: false } })).toBe(false)
    expect(isNavItemEnabled(settings, { features: { shop: false, chatbot: false } })).toBe(true)
  })

  it('parses admin.features leniently with all modules enabled by default', () => {
    expect(parseSiteFeatures(null)).toEqual(DEFAULT_SITE_FEATURES)
    expect(parseSiteFeatures('invalid')).toEqual(DEFAULT_SITE_FEATURES)
    expect(parseSiteFeatures({ shop: false, blog: 'nope', ai: false })).toEqual({
      ...DEFAULT_SITE_FEATURES,
      shop: false,
      ai: false,
    })
  })

  it('parses hosting_plans.allowed_features as null when unset and opt-in when set', () => {
    expect(parsePlanAllowedFeatures(null)).toBeNull()
    expect(parsePlanAllowedFeatures(undefined)).toBeNull()
    const parsed = parsePlanAllowedFeatures({ blog: true, forms: true, shop: 'nope' })
    expect(parsed?.blog).toBe(true)
    expect(parsed?.forms).toBe(true)
    expect(parsed?.shop).toBe(false)
    expect(parsed?.events).toBe(false)
  })

  it('intersects site features with plan allowed features', () => {
    const site = { ...DEFAULT_SITE_FEATURES, blog: false }
    expect(intersectSiteFeatures(site, null)).toEqual(site)
    const plan = parsePlanAllowedFeatures({ blog: true, forms: true })!
    const intersected = intersectSiteFeatures(site, plan)
    expect(intersected.blog).toBe(false)
    expect(intersected.forms).toBe(true)
    expect(intersected.shop).toBe(false)
  })

  it('blocks nav access when a module is excluded by the hosting plan', () => {
    const shop = findNavRule('/admin/shop')!
    expect(canAccessNavItem(shop, { role: 'admin', isSuperAdmin: false, planFeatures: null })).toBe(true)
    expect(canAccessNavItem(shop, { role: 'admin', isSuperAdmin: false, planFeatures: { shop: true } })).toBe(true)
    expect(canAccessNavItem(shop, { role: 'admin', isSuperAdmin: false, planFeatures: { shop: false } })).toBe(false)
    expect(isOutsidePlan(shop, { planFeatures: { shop: false } })).toBe(true)
    expect(isOutsidePlan(findNavRule('/admin/users')!, { planFeatures: { shop: false } })).toBe(false)
  })

  it('keeps Today\'s bookings while events or appointments is on, in the plan and in Features (QA BUG-051)', () => {
    const today = findNavRule('/admin/bookings/today')!
    const admin = { role: 'admin' as const, isSuperAdmin: false }
    expect(canAccessNavItem(today, { ...admin, planFeatures: { events: false, appointments: true } })).toBe(true)
    expect(canAccessNavItem(today, { ...admin, planFeatures: { events: false, appointments: false } })).toBe(false)
    expect(isOutsidePlan(today, { planFeatures: { events: false, appointments: false } })).toBe(true)
    expect(isNavItemEnabled(today, { features: { events: false } })).toBe(true)
    expect(isNavItemEnabled(today, { features: { events: false, appointments: false } })).toBe(false)
  })
})

describe('safeNextPath', () => {
  it('keeps same-site paths', () => {
    expect(safeNextPath('/admin/content?x=1', '/f')).toBe('/admin/content?x=1')
  })

  it('refuses anything a browser would read as another site', () => {
    // Browsers strip tab/newline anywhere in a URL ("/\t/evil.com" → "//evil.com") and
    // read a backslash anywhere as a slash.
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', '/\r/evil.com', '/x\\..\\evil.com', 'admin', 42, undefined]) {
      expect(safeNextPath(bad, '/f'), JSON.stringify(bad)).toBe('/f')
    }
  })
})

describe('evaluateArithmeticExpression', () => {
  it.each([
    ['2 + 3 * 4', 14],
    ['(2 + 3) * 4', 20],
    ['10 / 4', 2.5],
    ['10 % 3', 1],
    ['-3 + +5', 2],
    ['--2', 2],
    ['1.5 * 2', 3],
    ['  7  ', 7],
  ])('%s = %d', (expr, expected) => {
    expect(evaluateArithmeticExpression(expr)).toBe(expected)
  })

  it.each([
    'alert(1)',
    'constructor.constructor("return process")()',
    '1; 2',
    '2 ** 3',
    '(1 + 2',
    '1 +',
    '',
    '1.2.3',
    '[]',
    '1e3',
  ])('rejects non-arithmetic input: %s', (expr) => {
    expect(() => evaluateArithmeticExpression(expr)).toThrow()
  })

  it('follows IEEE semantics for division by zero rather than throwing', () => {
    expect(evaluateArithmeticExpression('1 / 0')).toBe(Infinity)
  })
})

describe('format', () => {
  it('formats bytes across unit thresholds', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(null)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1.00 KB')
    expect(formatBytes(1536)).toBe('1.50 KB')
    expect(formatBytes(20 * 1024 * 1024)).toBe('20.0 MB')
    expect(formatBytes(5 * 1024 ** 5)).toBe('5120.0 TB')
  })

  it('formats durations as m:ss', () => {
    expect(formatDuration(null)).toBe('--:--')
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(65.9)).toBe('1:05')
    expect(formatDuration(3600)).toBe('60:00')
  })

  it('formats prices with the currency and no forced decimals', () => {
    expect(formatPrice(10, 'USD')).toBe('$10')
    expect(formatPrice(9.99, 'EUR')).toBe('€9.99')
  })
})

describe('getErrorMessage', () => {
  it('prefers the server payload message, then the error message, then the fallback', () => {
    expect(getErrorMessage({ data: { message: 'server says' }, message: 'fetch failed' }, 'fb')).toBe('server says')
    expect(getErrorMessage(new Error('network down'), 'fb')).toBe('network down')
    expect(getErrorMessage(null, 'fb')).toBe('fb')
    expect(getErrorMessage('a string', 'fb')).toBe('fb')
  })
})

describe('isSessionNotFresh', () => {
  it('spots Better Auth refusing an old sign-in', () => {
    expect(isSessionNotFresh({ error: { code: 'SESSION_NOT_FRESH', message: 'Session is not fresh' } })).toBe(true)
  })
  it('ignores other errors and successes', () => {
    expect(isSessionNotFresh({ error: { code: 'UNAUTHORIZED' } })).toBe(false)
    expect(isSessionNotFresh({ error: null })).toBe(false)
    expect(isSessionNotFresh(null)).toBe(false)
  })
})

describe('uploadErrorMessage', () => {
  it('reads the message from an h3 error body', async () => {
    const { uploadErrorMessage } = await import('../../app/utils/upload-progress')
    expect(uploadErrorMessage({ message: 'Storage is full' })).toBe('Storage is full')
    expect(uploadErrorMessage({ statusMessage: 'Too big' })).toBe('Too big')
    expect(uploadErrorMessage(null)).toBeNull()
    expect(uploadErrorMessage({ message: '' })).toBeNull()
  })
})
