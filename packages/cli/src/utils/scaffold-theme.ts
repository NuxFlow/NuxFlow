import { outputFile } from 'fs-extra'
import { join } from 'node:path'

export async function scaffoldTheme(dir: string, name: string) {
  const files: Record<string, string> = {
    '.gitignore': `\
node_modules/
.DS_Store
`,

    'nuxflow.theme.json': JSON.stringify({ name, version: '1.0.0' }, null, 2) + '\n',

    'theme.css': `\
/*
 * ${name} — NuxFlow CSS Theme
 *
 * This stylesheet is injected into the <head> of every SSR page render.
 * Use the selectors and custom properties below, or write any CSS you need.
 *
 * Deploy:  nuxflow theme deploy --site https://your-site.com
 * Update:  nuxflow theme update --site https://your-site.com  (after first deploy)
 *
 * Full token/selector reference: themes/default/assets/css/theme.css in the
 * NuxFlow repo (also covers admin-dashboard chrome, which this starter omits).
 */


/* ─────────────────────────────────────────────────────────────────────────────
   Appearance settings bridge
   ─────────────────────────────────────────────────────────────────────────────
   These custom properties are injected automatically into every public page
   from Admin → Themes → Appearance and the Visual Customizer:

     --nuxflow-primary        The "Accent colour" value chosen in the picker.
     --nuxflow-on-primary     Text colour for anything filled with the accent:
                              white or dark (#0f172a), whichever reads better.
     --ui-color-primary-50…950  Nuxt UI palette mixed from the accent colour.
     --nuxflow-font           The "Body font" value (font-family stack).
     --nuxflow-heading-font   The "Heading font" value, when it differs.
     --ui-radius              Corner radius (Visual Customizer).
     --nuxflow-spacing-scale  Multiplies block top/bottom padding (default 1).
     --nuxflow-link           Link colour in posts and text blocks.

   Inline images (url("data:image/svg+xml,…"), PNG, JPEG, GIF, WebP, AVIF) are
   allowed; every other url() and @import is removed when the theme is saved.

   Example: .canvas-hero a { background: var(--nuxflow-primary, #6366f1); color: var(--nuxflow-on-primary, #ffffff); }
   ───────────────────────────────────────────────────────────────────────────── */


/* ─────────────────────────────────────────────────────────────────────────────
   Canvas block selectors
   ─────────────────────────────────────────────────────────────────────────────
   Every Canvas block renders with a semantic class on its root element. Target
   these to style pages built with the visual page builder. All blocks sit
   inside .nux-blocks.

     .canvas-hero          Hero / banner section
     .canvas-features      Feature grid section (.canvas-features-grid, .canvas-features-card)
     .canvas-image         Image block (<figure> inside holds the image)
     .canvas-gallery       Gallery block (.canvas-gallery-item, .canvas-gallery-caption, .canvas-gallery-picks, .canvas-gallery-download)
     .canvas-carousel      Image carousel / slider (.canvas-carousel-caption)
     .nux-lightbox-caption / .nux-lightbox-download  Full-screen gallery lightbox
     .canvas-text          Rich text / prose block
     .canvas-columns       Multi-column layout block
     .canvas-testimonial   Testimonial / quote card block
     .canvas-menu          Menu block (.canvas-menu-section, .canvas-menu-item, .canvas-menu-price, .canvas-menu-diet)
     .canvas-google-reviews  Google Reviews block (.canvas-google-reviews-summary, .canvas-google-review)
     .canvas-appointment   Book an Appointment block (.canvas-appointment-days, .canvas-appointment-times, .canvas-appointment-form)
     .canvas-availability  Availability Calendar block (.canvas-availability-month, .canvas-availability-day)
     .canvas-hours         Opening Hours block (.canvas-hours-status, .canvas-hours-table, .canvas-hours-today)
     .canvas-before-after  Before & After comparison slider (.canvas-before-after-frame, .canvas-before-after-handle)
     .canvas-logos         Logo Strip block (.canvas-logos-list, .canvas-logos-item)
     .canvas-map           Map block (.canvas-map-frame, .canvas-map-placeholder, .canvas-map-caption)
     .canvas-cta           Call-to-action banner block
     .canvas-spacer        Vertical spacer / divider block
     .canvas-calendar      Events Calendar block (.canvas-timetable, .canvas-timetable-day, .canvas-timetable-class)
     .canvas-class-passes  Class Passes block (.canvas-class-pass)
     .nuxflow-event-details / .nuxflow-event-rsvp  Event page details and booking form
     .canvas-signup        Signup box block (mailing list)
     .nuxflow-signup       Mailing-list signup popup (.nuxflow-signup--slide-in, .nuxflow-signup--modal, .nuxflow-signup-form)

   Canvas pages render full-width with no container — add max-width constraints
   inside your own selectors for large-screen layouts.

   .nux-content wraps TipTap-rendered rich text on non-Canvas pages (blog posts,
   simple content pages).
   ───────────────────────────────────────────────────────────────────────────── */

/* Style the hero headline with gradient text: */
/* .canvas-hero h1 {
  background: linear-gradient(135deg, #fff 30%, var(--nuxflow-primary, #6366f1) 100%);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
} */

/* Body copy follows the admin-configured font automatically: */
/* body { font-family: var(--nuxflow-font, system-ui, -apple-system, sans-serif); } */

.nux-content a       { color: var(--nuxflow-primary, #6366f1); }
.nux-content blockquote { border-left-color: var(--nuxflow-primary, #6366f1); }
`,

    'README.md': `# ${name}

A NuxFlow CSS theme.

## Quick start

\`\`\`bash
# Create an API key on your site first: Admin → Settings → API keys, with
# "Upload and update themes". Then:
export NUXFLOW_SITE=https://your-site.com
export NUXFLOW_API_KEY=nf_...

# Deploy for the first time (activates automatically if no theme is active)
nuxflow theme deploy

# Activate an already-deployed theme
nuxflow theme activate

# Update CSS after making changes
nuxflow theme update

# List installed themes or pull the current CSS back to theme.css
nuxflow theme list
nuxflow theme pull

# Remove a theme (add --delete-demo to also remove unmodified demo content)
nuxflow theme remove
\`\`\`

The \`deployedId\` field in \`nuxflow.theme.json\` is written automatically on first deploy
so \`update\`, \`activate\`, \`pull\`, and \`remove\` know which theme to target.

## How it works

The CSS in \`theme.css\` is stored in Cloudflare KV and injected into the HTML
\`<head>\` on every server-rendered page — no redeploy required.

## Bundling demo content & preview thumbnail (optional)

A theme can ship with a preview thumbnail (\`preview.jpg\` / \`thumbnail.png\`, or a
\`"thumbnail"\` path in \`nuxflow.theme.json\`) and seed content — pages, posts, menus,
forms — that the admin can one-click import after activating the theme (Admin → Themes →
Import demo content). To include demo content:

1. Build the pages/posts/menus/forms you want to ship on a real NuxFlow site.
2. Export them: \`GET /api/v1/backup\` on that site (admin-only) downloads a zip
   containing \`backup.json\` + an \`images/\` folder.
3. Copy \`backup.json\` into this folder as \`demo.json\`, and copy the \`images/\`
   folder alongside it.
4. Run \`nuxflow theme deploy\` again — the CLI automatically zips
   \`theme.css\` + \`theme.json\` + optional \`preview.*\` + \`demo.json\` + \`images/\`
   and uploads the bundle instead of a bare CSS payload.

Bundled (zip) deploys always create a new theme — the \`update\` command only
patches CSS on an existing theme, since demo content is a one-time import, not
something that's re-synced.
`,
  }

  for (const [filePath, content] of Object.entries(files)) {
    await outputFile(join(dir, filePath), content)
  }
}
