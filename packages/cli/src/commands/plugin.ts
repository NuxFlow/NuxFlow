import { defineCommand } from 'citty'
import { intro, text, confirm, outro, spinner } from '@clack/prompts'
import { consola } from 'consola'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { apiDelete, apiGet, apiPost, apiPut, ApiError, authenticateOrExit, AUTH_ARGS } from '../utils/api'
import { buildPlugin } from '../utils/build'
import { scaffoldPlugin } from '../utils/scaffold-plugin'
import { computeSha256, generateKeyPair, signPayload, type SigningPayload } from '../utils/signing'
import { readManifest as readManifestFile, orExit } from '../utils/manifest'

function readManifest(dir: string): Promise<PluginManifest> {
  return readManifestFile<PluginManifest>(dir, 'nuxflow.plugin.json', 'plugin')
}

interface PluginManifest {
  id: string
  name: string
  version: string
  description?: string
  publisherPublicKey?: string  // base64url SPKI — present after `nuxflow plugin keygen`
  // What the plugin asks to be allowed to do — an admin approves these when enabling it.
  // See docs/plugins.md ("Permissions") for the full list.
  permissions?: string[]
  // The settings form NuxFlow shows the admin (Admin → Plugins → Settings).
  settings?: Record<string, unknown>[]
}

const SIMPLE_PERMISSIONS = new Set(['storage', 'content:read', 'content:write', 'ai', 'notify', 'user:read'])

// The capabilities text that's signed and uploaded, or undefined when the plugin asks for
// nothing. The site validates it fully; this catches the common mistakes before a deploy.
function capabilitiesText(manifest: PluginManifest): string | undefined {
  const { permissions, settings } = manifest
  if (permissions === undefined && settings === undefined) return undefined
  if (permissions !== undefined && (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string'))) {
    throw new Error('"permissions" in nuxflow.plugin.json must be an array of strings')
  }
  if (settings !== undefined && !Array.isArray(settings)) {
    throw new Error('"settings" in nuxflow.plugin.json must be an array')
  }
  for (const p of permissions ?? []) {
    if (!SIMPLE_PERMISSIONS.has(p) && !p.startsWith('network:') && !p.startsWith('hook:')) {
      throw new Error(`Unknown permission "${p}" in nuxflow.plugin.json`)
    }
  }
  if ((permissions?.length ?? 0) === 0 && (settings?.length ?? 0) === 0) return undefined
  return JSON.stringify({ permissions: permissions ?? [], settings: settings ?? [] })
}

function toKebab(s: string) {
  return s.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
}

async function readDistJson(dir: string): Promise<Record<string, unknown>> {
  const p = join(dir, 'dist/plugin.json')
  if (!existsSync(p)) throw new Error('dist/plugin.json not found — run `nuxflow plugin build` first')
  return JSON.parse(await readFile(p, 'utf-8')) as Record<string, unknown>
}

async function readPrivateKey(dir: string): Promise<string> {
  const p = join(dir, '.nuxflow-private-key')
  if (!existsSync(p)) throw new Error('.nuxflow-private-key not found — run `nuxflow plugin keygen` first')
  return (await readFile(p, 'utf-8')).trim()
}

async function buildSigningPayload(
  manifest: PluginManifest,
  dist: Record<string, unknown>,
): Promise<SigningPayload> {
  return {
    id: manifest.id,
    version: manifest.version,
    serverChecksum: (dist.serverChecksum as string | undefined) ?? 'none',
    clientChecksum: (dist.clientChecksum as string | undefined) ?? 'none',
    definitionsChecksum: (dist.definitionsChecksum as string | undefined) ?? 'none',
    ...(typeof dist.capabilitiesChecksum === 'string' ? { capabilitiesChecksum: dist.capabilitiesChecksum } : {}),
  }
}

export const pluginCommand = defineCommand({
  meta: { description: 'Manage NuxFlow dynamic plugins' },
  subCommands: {

    // ── nuxflow plugin create ───────────────────────────────────────────────
    create: defineCommand({
      meta: { description: 'Scaffold a new dynamic plugin project' },
      async run() {
        intro('NuxFlow — Create Plugin')

        const rawName = await text({ message: 'Plugin name:', placeholder: 'my-plugin' })
        if (!rawName || typeof rawName !== 'string') { outro('Cancelled'); return }

        const id = toKebab(rawName)
        if (!id) { consola.error('Invalid plugin name'); process.exit(1) }

        const rawDesc = await text({
          message: 'Short description (optional):',
          placeholder: 'What does this plugin do?',
        })
        const description = typeof rawDesc === 'string' ? rawDesc : ''

        const outDir = resolve(process.cwd(), id)
        if (existsSync(outDir)) {
          consola.error(`Directory already exists: ${outDir}`)
          process.exit(1)
        }

        const ok = await confirm({ message: `Create plugin "${id}" in ./${id}/` })
        if (!ok) { outro('Cancelled'); return }

        const s = spinner()
        s.start('Generating plugin files…')
        await scaffoldPlugin(outDir, id, id, description)
        s.stop('Plugin files created.')

        outro(`
  Plugin ready at ./${id}/

  Next steps:
    cd ${id}
    nuxflow plugin keygen          # generate your publisher keypair first
    # Edit src/server.ts  (Cloudflare Worker API)
    # Edit src/client.ts  (Canvas block registration)
    nuxflow plugin build
    nuxflow plugin deploy --site https://your-site.com
        `)
      },
    }),

    // ── nuxflow plugin keygen ───────────────────────────────────────────────
    keygen: defineCommand({
      meta: { description: 'Generate an Ed25519 publisher keypair for this plugin' },
      async run() {
        intro('NuxFlow — Generate Publisher Keypair')
        const dir = process.cwd()

        const manifest = await orExit(readManifest(dir))

        if (manifest.publisherPublicKey) {
          const replace = await confirm({
            message: 'A keypair already exists for this plugin. Regenerating will invalidate all existing signatures. Continue?',
          })
          if (!replace) { outro('Cancelled'); return }
        }

        const s = spinner()
        s.start('Generating Ed25519 keypair…')

        const { privateKey, publicKey } = await generateKeyPair()

        // Write private key to a local-only file — never committed
        await writeFile(join(dir, '.nuxflow-private-key'), privateKey + '\n', { mode: 0o600 })

        // Embed public key in the manifest so it travels with the plugin source
        const updatedManifest = { ...manifest, publisherPublicKey: publicKey }
        await writeFile(
          join(dir, 'nuxflow.plugin.json'),
          JSON.stringify(updatedManifest, null, 2) + '\n',
        )

        s.stop('Keypair generated.')

        outro(`
  Private key → .nuxflow-private-key  (KEEP SECRET — never commit this)
  Public key  → nuxflow.plugin.json   (publisherPublicKey field)

  Add to .gitignore:
    .nuxflow-private-key

  The server will reject any plugin payload that doesn't carry a valid
  signature from this private key. Keep a secure backup of the private key
  — there is no recovery path if it is lost.
        `)
      },
    }),

    // ── nuxflow plugin build ────────────────────────────────────────────────
    build: defineCommand({
      meta: { description: 'Build the plugin in the current directory' },
      async run() {
        intro('NuxFlow — Build Plugin')
        const dir = process.cwd()

        const manifest = await orExit(readManifest(dir))

        if (!manifest.publisherPublicKey) {
          consola.error('No publisher keypair found. Run `nuxflow plugin keygen` before building.')
          process.exit(1)
        }

        const s = spinner()
        s.start(`Building ${manifest.name} v${manifest.version}…`)

        try {
          const { serverModule, serverChecksum, clientBundle, clientChecksum, blockDefinitions, definitionsChecksum } = await buildPlugin(dir)

          if (!serverModule && !clientBundle) {
            s.stop('Nothing built — add src/server.ts and/or src/client.ts')
            process.exit(1)
          }

          const capabilities = capabilitiesText(manifest)
          if (capabilities && JSON.parse(capabilities).permissions.length > 0 && !serverModule) {
            throw new Error('Permissions need a server module — add src/server.ts or remove "permissions" from nuxflow.plugin.json')
          }
          const capabilitiesChecksum = capabilities ? await computeSha256(capabilities) : undefined

          const payload = {
            id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            description: manifest.description ?? '',
            ...(serverModule ? { serverModule, serverChecksum } : {}),
            ...(clientBundle ? { clientBundle, clientChecksum } : {}),
            ...(blockDefinitions ? { blockDefinitions, definitionsChecksum } : {}),
            ...(capabilities ? { capabilities, capabilitiesChecksum } : {}),
          }

          await writeFile(join(dir, 'dist/plugin.json'), JSON.stringify(payload, null, 2) + '\n')

          const parts = [serverModule && 'server', clientBundle && 'client', blockDefinitions && 'block definitions', capabilities && 'permissions/settings'].filter(Boolean)
          s.stop(`Built: ${parts.join(' + ')} → dist/  (checksums included)`)
        } catch (e: unknown) {
          s.stop('Build failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }

        outro('Ready to deploy — run `nuxflow plugin deploy`')
      },
    }),

    // ── nuxflow plugin deploy ───────────────────────────────────────────────
    deploy: defineCommand({
      meta: { description: 'Install the plugin on a NuxFlow site (first time)' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Deploy Plugin')
        const dir = process.cwd()

        const [manifest, dist] = await Promise.all([
          orExit(readManifest(dir)),
          orExit(readDistJson(dir)),
        ])

        if (!manifest.publisherPublicKey) {
          consola.error('No publisher public key in nuxflow.plugin.json — run `nuxflow plugin keygen` first.')
          process.exit(1)
        }

        const privateKey = await orExit(readPrivateKey(dir))

        const s = spinner()
        s.start('Signing plugin payload…')

        const signingPayload = await buildSigningPayload(manifest, dist)
        const signature = await signPayload(privateKey, signingPayload)

        s.message('Authenticating…')

        const { site, apiKey } = authenticateOrExit(s, args)

        s.message(`Deploying ${manifest.name as string} v${manifest.version as string}…`)

        try {
          await apiPost(site, '/api/v1/dynamic-plugins', apiKey, {
            ...dist,
            publisherPublicKey: manifest.publisherPublicKey,
            signature,
          })
          s.stop('Deployed!')
        } catch (e: unknown) {
          s.stop('Deploy failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }

        outro(`Plugin installed. An admin reviews its permissions and enables it in Admin → Plugins.`)
      },
    }),

    // ── nuxflow plugin update ───────────────────────────────────────────────
    update: defineCommand({
      meta: { description: 'Update an installed plugin in place (keeps its settings and data)' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Update Plugin')
        const dir = process.cwd()

        const [manifest, dist] = await Promise.all([
          orExit(readManifest(dir)),
          orExit(readDistJson(dir)),
        ])

        if (!manifest.publisherPublicKey) {
          consola.error('No publisher public key in nuxflow.plugin.json — run `nuxflow plugin keygen` first.')
          process.exit(1)
        }

        const privateKey = await orExit(readPrivateKey(dir))

        const s = spinner()
        s.start('Signing plugin payload…')

        const signingPayload = await buildSigningPayload(manifest, dist)
        const signature = await signPayload(privateKey, signingPayload)

        s.message('Authenticating…')

        const { site, apiKey } = authenticateOrExit(s, args)

        s.message(`Updating ${manifest.name} to v${manifest.version}…`)
        const payload = { ...dist, publisherPublicKey: manifest.publisherPublicKey, signature }
        let result: { needsApproval?: boolean } = {}
        try {
          try {
            result = await apiPut(site, `/api/v1/dynamic-plugins/${encodeURIComponent(manifest.id)}`, apiKey, payload) as typeof result
          } catch (e: unknown) {
            // Not installed yet on this site — install it instead.
            if (!(e instanceof ApiError) || e.status !== 404) throw e
            await apiPost(site, '/api/v1/dynamic-plugins', apiKey, payload)
          }
          s.stop('Updated!')
        } catch (e: unknown) {
          s.stop('Update failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }

        outro(result.needsApproval
          ? 'Plugin updated. It asks for new permissions, so it was switched off until an admin reviews and re-enables it in Admin → Plugins.'
          : 'Plugin updated. Its settings, stored data and approval were kept.')
      },
    }),

    // ── nuxflow plugin list ─────────────────────────────────────────────────
    list: defineCommand({
      meta: { description: 'List dynamic plugins installed on a NuxFlow site' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Installed Plugins')
        const s = spinner()
        s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        s.message('Fetching installed plugins…')
        try {
          const res = await apiGet(site, '/api/v1/dynamic-plugins', apiKey) as {
            plugins?: Array<{ id: string; name: string; version: string; isActive: boolean }>
          }
          const plugins = res.plugins ?? []
          s.stop(`Found ${plugins.length} plugin${plugins.length === 1 ? '' : 's'}.`)
          if (plugins.length === 0) {
            consola.info('No dynamic plugins installed on this site.')
          } else {
            for (const p of plugins) {
              consola.log(`  ${p.id}  v${p.version}  [${p.isActive ? 'active' : 'disabled'}]  ${p.name}`)
            }
          }
        } catch (e: unknown) {
          s.stop('Failed to list plugins.')
          consola.error((e as Error).message)
          process.exit(1)
        }
        outro('Done.')
      },
    }),

    // ── nuxflow plugin remove ───────────────────────────────────────────────
    remove: defineCommand({
      meta: { description: 'Uninstall a dynamic plugin from a NuxFlow site' },
      args: {
        id: { type: 'positional', description: 'Plugin ID (defaults to id in nuxflow.plugin.json)', required: false },
        ...AUTH_ARGS,
      },
      async run({ args }) {
        intro('NuxFlow — Remove Plugin')
        let pluginId = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : ''
        if (!pluginId) {
          const manifest = await orExit(readManifest(process.cwd()))
          pluginId = manifest.id
        }
        const s = spinner()
        s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        s.message(`Removing plugin "${pluginId}"…`)
        try {
          await apiDelete(site, `/api/v1/dynamic-plugins/${encodeURIComponent(pluginId)}`, apiKey)
          s.stop('Removed!')
        } catch (e: unknown) {
          s.stop('Remove failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }
        outro(`Plugin "${pluginId}" has been removed from ${site}.`)
      },
    }),

  },
})
