export interface BackupSummary {
  presentSections: string[]
  counts: string[]
  userCount: number
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`
}

/**
 * Inspects a parsed `backup.json` object so the Restore UI can pre-select only
 * sections that actually have data and display a quick content summary.
 */
export function inspectBackupSummary(raw: Record<string, unknown>): BackupSummary {
  const presentSections: string[] = []
  const counts: string[] = []

  const contentCount = Array.isArray(raw.content) ? raw.content.length : 0
  if (contentCount > 0) {
    presentSections.push('content')
    counts.push(plural(contentCount, 'content item'))
  }

  const taxCount = Array.isArray(raw.taxonomies) ? raw.taxonomies.length : 0
  if (taxCount > 0) {
    presentSections.push('taxonomies')
    counts.push(plural(taxCount, 'taxonomy', 'taxonomies'))
  }

  const menuCount = Array.isArray(raw.menus) ? raw.menus.length : 0
  if (menuCount > 0) {
    presentSections.push('menus')
    counts.push(plural(menuCount, 'menu'))
  }

  const formCount = Array.isArray(raw.forms) ? raw.forms.length : 0
  if (formCount > 0) {
    presentSections.push('forms')
    counts.push(plural(formCount, 'form'))
  }

  const redirectCount = Array.isArray(raw.redirects) ? raw.redirects.length : 0
  if (redirectCount > 0) {
    presentSections.push('redirects')
    counts.push(plural(redirectCount, 'redirect'))
  }

  const settingCount = isPlainObject(raw.settings) ? Object.keys(raw.settings).length : 0
  if (settingCount > 0) {
    presentSections.push('settings')
    counts.push(plural(settingCount, 'setting'))
  }

  if (isPlainObject(raw.site) && Boolean(raw.site.name || raw.site.locale || raw.site.timezone)) {
    presentSections.push('site')
  }

  const themeCount = Array.isArray(raw.themes) ? raw.themes.length : 0
  if (themeCount > 0) {
    presentSections.push('themes')
    counts.push(plural(themeCount, 'theme'))
  }

  const pluginCount = Array.isArray(raw.plugins) ? raw.plugins.length : 0
  if (pluginCount > 0) {
    presentSections.push('plugins')
    counts.push(plural(pluginCount, 'plugin'))
  }

  const userCount = Array.isArray(raw.users) ? raw.users.length : 0
  if (userCount > 0) {
    presentSections.push('users')
    counts.push(plural(userCount, 'team member'))
  }

  const tierCount = Array.isArray(raw.membershipTiers) ? raw.membershipTiers.length : 0
  const passCount = Array.isArray(raw.classPasses) ? raw.classPasses.length : 0
  if (tierCount > 0 || passCount > 0) {
    presentSections.push('membershipTiers')
    if (tierCount > 0) counts.push(plural(tierCount, 'membership tier'))
    if (passCount > 0) counts.push(plural(passCount, 'class pass', 'class passes'))
  }

  const mediaCount = Array.isArray(raw.media) ? raw.media.length : 0
  if (mediaCount > 0) {
    counts.push(plural(mediaCount, 'media file'))
  }

  return { presentSections, counts, userCount }
}
