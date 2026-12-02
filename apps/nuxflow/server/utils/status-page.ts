import { escapeHtml } from '../../shared/lib/html-text'

// The plain pages 02.multi-site.ts answers with when a site can't be shown (not found,
// suspended, maintenance). Self-contained HTML: no app, theme or custom code runs on them.

export interface StatusPageOptions {
  title: string
  message: string
  icon: string
  /** The site's name, shown above the heading when known. */
  siteName?: string | null
}

export function statusPageHtml(opts: StatusPageOptions): string {
  const site = opts.siteName ? `<p class="site">${escapeHtml(opts.siteName)}</p>` : ''
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(opts.title)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0f172a;color:#f8fafc}
  .wrap{text-align:center;max-width:480px;padding:2.5rem 2rem}
  .icon{font-size:3rem;margin-bottom:1.5rem}
  .site{color:#cbd5e1;font-weight:600;margin-bottom:.5rem}
  h1{font-size:1.75rem;font-weight:700;letter-spacing:-.02em;margin-bottom:.75rem}
  p{color:#94a3b8;line-height:1.6;font-size:1rem}
</style>
</head>
<body>
  <div class="wrap">
    <div class="icon">${opts.icon}</div>
    ${site}
    <h1>${escapeHtml(opts.title)}</h1>
    <p>${escapeHtml(opts.message)}</p>
  </div>
</body>
</html>`
}

/**
 * Pages that must keep working while a site is in maintenance or suspended, or nobody could
 * sign in to switch it back (single-site installs sign in on the site's own domain).
 */
const SIGN_IN_PATHS = ['/login', '/forgot-password', '/reset-password', '/authorize', '/_nuxflow/auth/start', '/_nuxflow/auth/callback']

export function isSignInPath(path: string): boolean {
  return SIGN_IN_PATHS.some(p => path === p || path.startsWith(`${p}/`))
}
