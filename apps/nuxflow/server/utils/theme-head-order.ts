/**
 * Where the theme's `<style>` blocks go in the SSR head: before the site's own accent colour
 * and fonts (`site-settings-resolver.ts`, whose render:html hook runs first), so the admin's
 * choices win over a theme that sets its own colours and fonts (QA BUG-013). Else at the end.
 */
export function themeInsertIndex(head: string[]): number {
  const i = head.findIndex(h => h.startsWith('<style data-nuxflow-on-primary>') || h.startsWith('<style data-nuxflow-appearance>'))
  return i === -1 ? head.length : i
}
