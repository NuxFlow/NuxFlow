import { defineCommand } from 'citty'
import { intro, text, confirm, outro, spinner, isCancel } from '@clack/prompts'
import { consola } from 'consola'
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { apiDelete, apiGet, apiPost, apiPut, ApiError, authenticateOrExit, AUTH_ARGS } from '../utils/api'
import { buildPlugin } from '../utils/build'
import { scaffoldPlugin } from '../utils/scaffold-plugin'
import { computeSha256, generateKeyPair, isCurrentPublicKey, publicKeyFor, signPayload, type SigningPayload } from '../utils/signing'
import { readManifest as readManifestFile, orExit } from '../utils/manifest'
import {
  assertDistMatchesManifest,
  validateCapabilities,
  validatePluginManifest,
  type PluginManifest,
} from '../utils/validate'

function readManifest(dir: string): Promise<PluginManifest> {
  return readManifestFile<PluginManifest>(dir, 'nuxflow.plugin.json', 'plugin')
}

function toKebab(s: string) {
  return s.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
}

async function readDistJson(dir: string): Promise<Record<string, unknown>> {
  const p = join(dir, 'dist/plugin.json')
  if (!existsSync(p)) throw new Error('dist/plugin.json not found — run `nuxflow plugin build` first')
  return JSON.parse(await readFile(p, 'utf-8')) as Record<string, unknown>
}

// Plugin keys moved from Ed25519 to ML-DSA-87 in Dec 2026; an old key can't sign any more.
const OLD_KEY_MESSAGE = 'This plugin\'s publisher key is an old Ed25519 key, which NuxFlow no longer accepts. Run `nuxflow plugin keygen --yes` to make an ML-DSA-87 key pair, then build and deploy again. Sites that already have this plugin need its trust record reset by a super admin (the key changed).'

async function readPrivateKey(dir: string): Promise<string> {
  const p = join(dir, '.nuxflow-private-key')
  if (!existsSync(p)) throw new Error('.nuxflow-private-key not found — run `nuxflow plugin keygen` first')
  return (await readFile(p, 'utf-8')).trim()
}

function buildSigningPayload(
  manifest: PluginManifest,
  dist: Record<string, unknown>,
): SigningPayload {
  return {
    id: manifest.id,
    version: manifest.version,
    serverChecksum: (dist.serverChecksum as string | undefined) ?? 'none',
    clientChecksum: (dist.clientChecksum as string | undefined) ?? 'none',
    definitionsChecksum: (dist.definitionsChecksum as string | undefined) ?? 'none',
    ...(typeof dist.capabilitiesChecksum === 'string' ? { capabilitiesChecksum: dist.capabilitiesChecksum } : {}),
  }
}

async function prepareSignedPackage(dir: string): Promise<{
  manifest: PluginManifest
  payload: Record<string, unknown>
}> {
  const [manifest, dist] = await Promise.all([
    orExit(readManifest(dir)),
    orExit(readDistJson(dir)),
  ])

  if (!manifest.publisherPublicKey) {
    consola.error('No publisher public key in nuxflow.plugin.json — run `nuxflow plugin keygen` first.')
    process.exit(1)
  }
  if (!isCurrentPublicKey(manifest.publisherPublicKey)) {
    consola.error(OLD_KEY_MESSAGE)
    process.exit(1)
  }

  try {
    validatePluginManifest(manifest)
    assertDistMatchesManifest(manifest, dist)
  } catch (e: unknown) {
    consola.error((e as Error).message)
    process.exit(1)
  }

  const privateKey = await orExit(readPrivateKey(dir))
  let signature: string
  try {
    if (publicKeyFor(privateKey) !== manifest.publisherPublicKey) {
      throw new Error('.nuxflow-private-key does not belong to the publisherPublicKey in nuxflow.plugin.json.')
    }
    signature = await signPayload(privateKey, buildSigningPayload(manifest, dist))
  } catch (e: unknown) {
    consola.error((e as Error).message)
    process.exit(1)
  }
  return {
    manifest,
    payload: {
      ...dist,
      publisherPublicKey: manifest.publisherPublicKey,
      signature,
    },
  }
}

export const pluginCommand = defineCommand({
  meta: { description: 'Manage NuxFlow dynamic plugins' },
  subCommands: {

    // ── nuxflow plugin create ───────────────────────────────────────────────
    create: defineCommand({
      meta: { description: 'Scaffold a new dynamic plugin project' },
      args: {
        name: { type: 'string', description: 'Plugin name (skips prompt)' },
        description: { type: 'string', description: 'Short description (optional)' },
        yes: { type: 'boolean', alias: 'y', description: 'Skip confirmation prompt' },
      },
      async run({ args }) {
        intro('NuxFlow — Create Plugin')

        const rawName = typeof args.name === 'string' && args.name.trim()
          ? args.name
          : await text({ message: 'Plugin name:', placeholder: 'my-plugin' })
        if (isCancel(rawName) || !rawName || typeof rawName !== 'string') { outro('Cancelled'); return }

        const displayName = rawName.trim()
        const id = toKebab(displayName)
        if (!id) { consola.error('Invalid plugin name'); process.exit(1) }

        let description = ''
        if (typeof args.description === 'string') {
          description = args.description.trim()
        } else if (typeof args.name !== 'string') {
          const rawDesc = await text({
            message: 'Short description (optional):',
            placeholder: 'What does this plugin do?',
          })
          if (isCancel(rawDesc)) { outro('Cancelled'); return }
          description = typeof rawDesc === 'string' ? rawDesc.trim() : ''
        }

        const outDir = resolve(process.cwd(), id)
        if (existsSync(outDir)) {
          consola.error(`Directory already exists: ${outDir}`)
          process.exit(1)
        }

        if (!args.yes) {
          const ok = await confirm({ message: `Create plugin "${displayName}" (${id}) in ./${id}/` })
          if (isCancel(ok) || !ok) { outro('Cancelled'); return }
        }

        const s = spinner()
        s.start('Generating plugin files…')
        await scaffoldPlugin(outDir, id, displayName, description)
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
      meta: { description: 'Generate an ML-DSA-87 publisher keypair for this plugin' },
      args: {
        yes: { type: 'boolean', alias: 'y', description: 'Overwrite existing keypair without prompting' },
      },
      async run({ args }) {
        intro('NuxFlow — Generate Publisher Keypair')
        const dir = process.cwd()

        const manifest = await orExit(readManifest(dir))

        if (manifest.publisherPublicKey && !args.yes) {
          const replace = await confirm({
            message: 'A keypair already exists for this plugin. Regenerating will invalidate all existing signatures. Continue?',
            initialValue: false,
          })
          if (isCancel(replace) || !replace) { outro('Cancelled'); return }
        }

        const s = spinner()
        s.start('Generating ML-DSA-87 keypair…')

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
        if (!isCurrentPublicKey(manifest.publisherPublicKey)) {
          consola.error(OLD_KEY_MESSAGE)
          process.exit(1)
        }

        try {
          validatePluginManifest(manifest)
        } catch (e: unknown) {
          consola.error((e as Error).message)
          process.exit(1)
        }

        const s = spinner()
        s.start(`Building ${manifest.name} v${manifest.version}…`)

        try {
          const { serverModule, serverChecksum, clientBundle, clientChecksum, blockDefinitions, definitionsChecksum } = await buildPlugin(dir, manifest.id)

          if (!serverModule && !clientBundle) {
            s.stop('Nothing built — add src/server.ts and/or src/client.ts')
            process.exit(1)
          }

          const capabilities = validateCapabilities(manifest)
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

        outro('Ready to deploy — run `nuxflow plugin deploy` (or `nuxflow plugin pack` for manual upload)')
      },
    }),

    // ── nuxflow plugin pack ─────────────────────────────────────────────────
    pack: defineCommand({
      meta: { description: 'Create a signed plugin JSON bundle for manual Admin UI upload' },
      args: {
        out: { type: 'string', description: 'Output file path (default: dist/plugin.signed.json)' },
      },
      async run({ args }) {
        intro('NuxFlow — Pack Signed Plugin')
        const dir = process.cwd()
        const outFile = resolve(dir, typeof args.out === 'string' && args.out.trim() ? args.out.trim() : 'dist/plugin.signed.json')

        const s = spinner()
        s.start('Signing plugin payload…')
        const { manifest, payload } = await prepareSignedPackage(dir)
        await writeFile(outFile, JSON.stringify(payload, null, 2) + '\n')
        s.stop(`Signed ${manifest.name} v${manifest.version} → ${outFile}`)

        outro('Upload or paste this file in Admin → Plugins → Upload plugin.')
      },
    }),

    // ── nuxflow plugin deploy ───────────────────────────────────────────────
    deploy: defineCommand({
      meta: { description: 'Install the plugin on a NuxFlow site (first time)' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Deploy Plugin')
        const dir = process.cwd()

        const s = spinner()
        s.start('Signing plugin payload…')
        const { manifest, payload } = await prepareSignedPackage(dir)

        s.message('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)

        s.message(`Deploying ${manifest.name} v${manifest.version}…`)

        try {
          await apiPost(site, '/api/v1/dynamic-plugins', apiKey, payload)
          s.stop('Deployed!')
        } catch (e: unknown) {
          s.stop('Deploy failed.')
          consola.error((e as Error).message)
          process.exit(1)
        }

        outro('Plugin installed. An admin reviews its permissions and enables it in Admin → Plugins.')
      },
    }),

    // ── nuxflow plugin update ───────────────────────────────────────────────
    update: defineCommand({
      meta: { description: 'Update an installed plugin in place (keeps its settings and data)' },
      args: { ...AUTH_ARGS },
      async run({ args }) {
        intro('NuxFlow — Update Plugin')
        const dir = process.cwd()

        const s = spinner()
        s.start('Signing plugin payload…')
        const { manifest, payload } = await prepareSignedPackage(dir)

        s.message('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)

        s.message(`Updating ${manifest.name} to v${manifest.version}…`)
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
      args: {
        json: { type: 'boolean', description: 'Output raw JSON' },
        ...AUTH_ARGS,
      },
      async run({ args }) {
        if (!args.json) intro('NuxFlow — Installed Plugins')
        const s = spinner()
        if (!args.json) s.start('Authenticating…')
        const { site, apiKey } = authenticateOrExit(s, args)
        if (!args.json) s.message('Fetching installed plugins…')
        try {
          const res = await apiGet(site, '/api/v1/dynamic-plugins', apiKey) as {
            plugins?: Array<{ id: string; name: string; version: string; isActive: boolean; needsApproval?: boolean }>
          }
          const plugins = res.plugins ?? []
          if (args.json) {
            // eslint-disable-next-line no-console -- JSON CLI output
            console.log(JSON.stringify(plugins, null, 2))
            return
          }
          s.stop(`Found ${plugins.length} plugin${plugins.length === 1 ? '' : 's'}.`)
          if (plugins.length === 0) {
            consola.info('No dynamic plugins installed on this site.')
          } else {
            for (const p of plugins) {
              const status = p.isActive
                ? 'active'
                : p.needsApproval
                  ? 'disabled — needs approval'
                  : 'disabled'
              consola.log(`  ${p.id}  v${p.version}  [${status}]  ${p.name}`)
            }
          }
        } catch (e: unknown) {
          if (!args.json) s.stop('Failed to list plugins.')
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
