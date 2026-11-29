import { defineCommand } from 'citty'
import { intro, text, confirm, outro, spinner, isCancel } from '@clack/prompts'
import { consola } from 'consola'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { apiDelete, apiGet, apiPost, apiPatch, apiPostZip, authenticateOrExit, AUTH_ARGS } from '../utils/api'
import { scaffoldTheme } from '../utils/scaffold-theme'
import { readManifest as readManifestFile, orExit } from '../utils/manifest'
import { buildThemeBundleZip, type ThemeManifest } from '../utils/theme-bundle'

interface DeployResponse {
  id?: string
  hasDemoContent?: boolean
  failedImages?: string[]
}

function readManifest(dir: string): Promise<ThemeManifest> {
  return readManifestFile<ThemeManifest>(dir, 'nuxflow.theme.json', 'theme')
}

async function readCss(dir: string): Promise<string> {
  const p = join(dir, 'theme.css')
  if (!existsSync(p)) throw new Error('theme.css not found — run this command from a theme directory')
  return readFile(p, 'utf-8')
}

async function resolveThemeId(argId: unknown): Promise<string> {
  if (typeof argId === 'string' && argId.trim()) return argId.trim()
  const manifest = await orExit(readManifest(process.cwd()))
  if (!manifest.deployedId) {
    consola.error('No deployedId in nuxflow.theme.json — pass a theme ID or run `nuxflow theme deploy` first')
    process.exit(1)
  }
  return manifest.deployedId
}

export const themeCommand = defineCommand({
  meta: { description: 'Manage NuxFlow CSS themes' },
  subCommands: {

    // ── nuxflow theme create ────────────────────────────────────────────────
    create: defineCommand({
      meta: { description: 'Scaffold a new CSS theme project' },
      args: {
        name: { type: 'string', description: 'Theme name (skips prompt)' },
        yes: { type: 'boolean', alias: 'y', description: 'Skip confirmation prompt' },
      },
      async run({ args }) {
        intro('NuxFlow — Create Theme')

        const rawName = typeof args.name === 'string' && args.name.trim()
          ? args.name
          : await text({ message: 'Theme name:', placeholder: 'my-theme' })
        if (isCancel(rawName) || !rawName || typeof rawName !== 'string') { outro('Cancelled'); return }

        const name = rawName.trim()
        const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
        if (!slug) { consola.error('Invalid theme name — use letters or digits'); process.exit(1) }

        const outDir = resolve(process.cwd(), slug)

        if (existsSync(outDir)) {
          consola.error(`Directory already exists: ${outDir}`)
          process.exit(1)
        }

        if (!args.yes) {
          const ok = await confirm({ message: `Create theme "${name}" in ./${slug}/` })
          if (isCancel(ok) || !ok) { outro('Cancelled'); return }
        }

        const s = spinner()
        s.start('Generating theme files…')
        await scaffoldTheme(outDir, name)
        s.stop('Theme files created.')

        outro(`
  Theme ready at ./${slug}/

  Next steps:
    cd ${slug}
    # Edit theme.css
    nuxflow theme deploy --site https://your-site.com
        `)
      },
    }),

    // ── nuxflow theme deploy ────────────────────────────────────────────────
    deploy: defineCommand({
      meta: { description: 'Upload the theme to a NuxFlow site (first time)' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Deploy Theme')
        const dir = process.cwd()

        const manifest = await orExit(readManifest(dir))

        const css = await orExit(readCss(dir))

        const bundleZip = await buildThemeBundleZip(dir, manifest, css)

        const s = spinner()
        s.start('Authenticating…')

        const { site, apiKey } = authenticateOrExit(s, args)

        s.message(bundleZip
          ? `Uploading "${manifest.name}" v${manifest.version} (zip bundle)…`
          : `Uploading "${manifest.name}" v${manifest.version}…`)

        try {
          const res = bundleZip
            ? await apiPostZip(site, '/api/v1/themes', apiKey, `${manifest.name.toLowerCase().replace(/\s+/g, '-')}.zip`, bundleZip) as DeployResponse
            : await apiPost(site, '/api/v1/themes', apiKey, {
                name: manifest.name,
                version: manifest.version,
                css,
              }) as DeployResponse

          // Persist the server-assigned ID so future `update` calls work without UI
          if (res.id) {
            const updated: ThemeManifest = { ...manifest, deployedId: res.id }
            await writeFile(join(dir, 'nuxflow.theme.json'), JSON.stringify(updated, null, 2) + '\n')
          }

          s.stop('Deployed!')

          if (res.hasDemoContent) consola.info('Demo content uploaded — import it from Admin → Themes after activating.')
          if (res.failedImages?.length) consola.warn(`Some demo images failed to upload: ${res.failedImages.join(', ')}`)
        } catch (e: unknown) {
          s.stop('Deploy failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }

        outro('Theme uploaded. Activate it in the NuxFlow admin → Themes (or `nuxflow theme activate`).')
      },
    }),

    // ── nuxflow theme update ────────────────────────────────────────────────
    update: defineCommand({
      meta: { description: 'Push updated CSS to an already-deployed theme' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Update Theme')
        const dir = process.cwd()

        const manifest = await orExit(readManifest(dir))

        if (!manifest.deployedId) {
          consola.error('No deployedId in nuxflow.theme.json — run `nuxflow theme deploy` first')
          process.exit(1)
        }

        const css = await orExit(readCss(dir))

        const s = spinner()
        s.start('Authenticating…')

        const { site, apiKey } = authenticateOrExit(s, args)

        s.message(`Updating "${manifest.name}"…`)

        try {
          await apiPatch(site, `/api/v1/themes/${encodeURIComponent(manifest.deployedId)}/css`, apiKey, {
            css,
            name: manifest.name,
            version: manifest.version,
          })
          s.stop('Updated!')
        } catch (e: unknown) {
          s.stop('Update failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }

        outro('Theme CSS and metadata updated — live on the next page request, no redeploy needed.')
      },
    }),

    // ── nuxflow theme list ──────────────────────────────────────────────────
    list: defineCommand({
      meta: { description: 'List themes installed on a NuxFlow site' },
      args: {
        json: { type: 'boolean', description: 'Output raw JSON' },
        ...AUTH_ARGS,
      },
      async run({ args }) {
        if (!args.json) intro('NuxFlow — Installed Themes')
        const s = spinner()
        if (!args.json) s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        if (!args.json) s.message('Fetching installed themes…')
        try {
          const res = await apiGet(site, '/api/v1/themes', apiKey) as {
            themes?: Array<{ id: string; name: string; version: string; isActive: boolean; hasCss?: boolean }>
          }
          const themes = res.themes ?? []
          if (args.json) {
            // eslint-disable-next-line no-console -- JSON CLI output
            console.log(JSON.stringify(themes, null, 2))
            return
          }
          s.stop(`Found ${themes.length} theme${themes.length === 1 ? '' : 's'}.`)
          if (themes.length === 0) {
            consola.info('No themes installed on this site.')
          } else {
            for (const t of themes) {
              const kind = t.hasCss === false ? 'bundled' : 'css'
              consola.log(`  ${t.id}  v${t.version}  [${t.isActive ? 'active' : 'inactive'}]  (${kind})  ${t.name}`)
            }
          }
        } catch (e: unknown) {
          if (!args.json) s.stop('Failed to list themes.')
          consola.error((e as Error).message)
          process.exit(1)
        }
        outro('Done.')
      },
    }),

    // ── nuxflow theme pull ──────────────────────────────────────────────────
    pull: defineCommand({
      meta: { description: 'Download a deployed CSS theme stylesheet to theme.css' },
      args: {
        id: { type: 'positional', description: 'Theme ID (defaults to deployedId in nuxflow.theme.json)', required: false },
        out: { type: 'string', description: 'Output file path (default: theme.css)' },
        ...AUTH_ARGS,
      },
      async run({ args }) {
        intro('NuxFlow — Pull Theme CSS')
        const themeId = await resolveThemeId(args.id)
        const outPath = resolve(process.cwd(), typeof args.out === 'string' && args.out.trim() ? args.out.trim() : 'theme.css')

        const s = spinner()
        s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        s.message(`Downloading CSS for "${themeId}"…`)
        try {
          const res = await apiGet(site, `/api/v1/themes/${encodeURIComponent(themeId)}/css`, apiKey) as { css?: string }
          await writeFile(outPath, res.css ?? '')
          s.stop(`Saved → ${outPath}`)
        } catch (e: unknown) {
          s.stop('Pull failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }
        outro('Done.')
      },
    }),

    // ── nuxflow theme activate ──────────────────────────────────────────────
    activate: defineCommand({
      meta: { description: 'Activate a deployed theme on a NuxFlow site' },
      args: {
        id: { type: 'positional', description: 'Theme ID (defaults to deployedId in nuxflow.theme.json)', required: false },
        ...AUTH_ARGS,
      },
      async run({ args }) {
        intro('NuxFlow — Activate Theme')
        const themeId = await resolveThemeId(args.id)
        const s = spinner()
        s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        s.message(`Activating theme "${themeId}"…`)
        try {
          await apiPost(site, `/api/v1/themes/${encodeURIComponent(themeId)}/activate`, apiKey, {})
          s.stop('Activated!')
        } catch (e: unknown) {
          s.stop('Activation failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }
        outro(`Theme "${themeId}" is now active on ${site}.`)
      },
    }),

    // ── nuxflow theme remove ────────────────────────────────────────────────
    remove: defineCommand({
      meta: { description: 'Delete a deployed theme from a NuxFlow site' },
      args: {
        id: { type: 'positional', description: 'Theme ID (defaults to deployedId in nuxflow.theme.json)', required: false },
        'delete-demo': { type: 'boolean', description: 'Also delete unmodified demo content imported with this theme' },
        ...AUTH_ARGS,
      },
      async run({ args }) {
        intro('NuxFlow — Remove Theme')
        const dir = process.cwd()
        const themeId = await resolveThemeId(args.id)
        const s = spinner()
        s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        s.message(`Removing theme "${themeId}"…`)
        const query = args['delete-demo'] ? '?deleteDemo=true' : ''
        try {
          await apiDelete(site, `/api/v1/themes/${encodeURIComponent(themeId)}${query}`, apiKey)
          const manifestPath = join(dir, 'nuxflow.theme.json')
          if (existsSync(manifestPath)) {
            const manifest = await readManifest(dir).catch(() => null)
            if (manifest && manifest.deployedId === themeId) {
              const { deployedId: _removed, ...rest } = manifest
              await writeFile(manifestPath, JSON.stringify(rest, null, 2) + '\n')
            }
          }
          s.stop('Removed!')
        } catch (e: unknown) {
          s.stop('Remove failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }
        outro(`Theme "${themeId}" has been removed from ${site}.`)
      },
    }),

  },
})
