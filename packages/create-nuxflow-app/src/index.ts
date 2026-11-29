import * as p from '@clack/prompts'
import { downloadTemplate } from 'giget'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join, resolve, basename } from 'node:path'

// Download the latest published GitHub Release tag (falling back to `main` if no
// release exists yet or GitHub API is unreachable). NUXFLOW_TEMPLATE_REF overrides it
// (a branch, tag, or commit) for testing unreleased changes.
const DOCS_URL = 'https://nuxflow.dev/docs'
const GITHUB_URL = 'https://github.com/NuxFlow/NuxFlow'
const LATEST_RELEASE_API = 'https://api.github.com/repos/NuxFlow/NuxFlow/releases/latest'

async function resolveTemplateRef(): Promise<string> {
  if (process.env.NUXFLOW_TEMPLATE_REF) {
    return process.env.NUXFLOW_TEMPLATE_REF
  }
  try {
    const res = await fetch(LATEST_RELEASE_API, {
      headers: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'create-nuxflow-app',
      },
      signal: AbortSignal.timeout(5_000),
    })
    if (res.ok) {
      const data = await res.json() as { tag_name?: unknown }
      if (typeof data.tag_name === 'string' && data.tag_name.trim()) {
        return data.tag_name.trim()
      }
    }
  }
  catch {
    // Fall back to main on network error or timeout.
  }
  return 'main'
}

function generateSecret(): string {
  const bytes = new Uint8Array(48)
  globalThis.crypto.getRandomValues(bytes)
  return Buffer.from(bytes).toString('base64url')
}

function buildEnv(template: string, secret: string, siteUrl: string): string {
  return template
    .replace(
      /NUXT_BETTER_AUTH_SECRET=.*/,
      `NUXT_BETTER_AUTH_SECRET=${secret}`,
    )
    .replace(
      /NUXT_PUBLIC_SITE_URL=.*/,
      `NUXT_PUBLIC_SITE_URL=${siteUrl}`,
    )
}

function hasPnpm(): boolean {
  try {
    execSync('pnpm --version', { stdio: 'pipe' })
    return true
  }
  catch {
    return false
  }
}

function parseCliArgs(argv: string[]): {
  dir?: string
  url?: string
  install?: boolean
} {
  const result: { dir?: string; url?: string; install?: boolean } = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--install') {
      result.install = true
    } else if (arg === '--no-install') {
      result.install = false
    } else if (arg === '--url' && argv[i + 1]) {
      result.url = argv[++i]
    } else if (arg.startsWith('--url=')) {
      result.url = arg.slice('--url='.length)
    } else if (!arg.startsWith('-') && !result.dir) {
      result.dir = arg
    }
  }
  return result
}

async function main() {
  const cliArgs = parseCliArgs(process.argv.slice(2))
  p.intro('create-nuxflow-app  —  Edge-native CMS on Nuxt 4 + Cloudflare Workers')

  // ── 1. Project directory ──────────────────────────────────────────────────
  let dir: string | symbol
  if (cliArgs.dir) {
    if (existsSync(resolve(cliArgs.dir))) {
      p.cancel(`"${cliArgs.dir}" already exists — choose a different name`)
      process.exit(1)
    }
    dir = cliArgs.dir
  } else {
    dir = await p.text({
      message: 'Where should we create your project?',
      placeholder: './my-nuxflow-site',
      validate(value) {
        if (!value.trim()) return 'Please enter a directory name'
        if (existsSync(resolve(value))) return `"${value}" already exists — choose a different name`
      },
    })
    if (p.isCancel(dir)) { p.cancel('Cancelled.'); process.exit(0) }
  }

  const targetDir = resolve(dir as string)
  const projectName = basename(targetDir)

  // ── 2. Site URL ───────────────────────────────────────────────────────────
  let siteUrl: string | symbol
  if (cliArgs.url) {
    try { new URL(cliArgs.url) }
    catch {
      p.cancel(`--url must be a valid URL (got "${cliArgs.url}")`)
      process.exit(1)
    }
    siteUrl = cliArgs.url
  } else {
    siteUrl = await p.text({
      message: 'What will your production site URL be?',
      placeholder: 'https://yourdomain.com',
      defaultValue: 'https://yourdomain.com',
      validate(value) {
        if (!value.trim()) return 'Please enter a URL'
        try { new URL(value) }
        catch { return 'Must be a valid URL (e.g. https://yourdomain.com)' }
      },
    })
    if (p.isCancel(siteUrl)) { p.cancel('Cancelled.'); process.exit(0) }
  }

  // ── 3. pnpm install? ──────────────────────────────────────────────────────
  const pnpmAvailable = hasPnpm()
  let installDeps: boolean | symbol
  if (!pnpmAvailable) {
    installDeps = false
  } else if (cliArgs.install !== undefined) {
    installDeps = cliArgs.install
  } else {
    installDeps = await p.confirm({
      message: 'Install dependencies now?',
      initialValue: true,
    })
    if (p.isCancel(installDeps)) { p.cancel('Cancelled.'); process.exit(0) }
  }

  // ── 4. Download template ──────────────────────────────────────────────────
  const s = p.spinner()
  s.start('Resolving latest NuxFlow release...')
  const templateRef = await resolveTemplateRef()
  const repo = `github:NuxFlow/NuxFlow#${templateRef}`
  s.message(`Downloading NuxFlow (${templateRef})...`)

  try {
    await downloadTemplate(repo, { dir: targetDir, preferOffline: false })
  }
  catch (err) {
    s.stop('Download failed')
    p.cancel(`Could not download NuxFlow (${templateRef}): ${(err as Error).message}\n\nCheck your internet connection and try again.`)
    process.exit(1)
  }

  s.stop('Downloaded NuxFlow')

  // ── 5. Configure wrangler.toml ────────────────────────────────────────────
  const appDir = join(targetDir, 'apps', 'nuxflow')
  const wranglerExample = join(appDir, 'wrangler.toml.example')
  const wranglerDest = join(appDir, 'wrangler.toml')

  if (existsSync(wranglerExample) && !existsSync(wranglerDest)) {
    writeFileSync(wranglerDest, readFileSync(wranglerExample, 'utf8'))
  }

  // ── 6. Configure .env ─────────────────────────────────────────────────────
  const envExample = join(appDir, '.env.example')
  const envDest = join(appDir, '.env')

  if (existsSync(envExample) && !existsSync(envDest)) {
    const secret = generateSecret()
    const envContent = buildEnv(readFileSync(envExample, 'utf8'), secret, siteUrl as string)
    writeFileSync(envDest, envContent)
  }

  // ── 7. Install dependencies ───────────────────────────────────────────────
  if (installDeps) {
    p.log.step('Installing dependencies — this takes a minute on first install...')
    try {
      execSync('pnpm install', { cwd: targetDir, stdio: 'inherit' })
      p.log.success('Dependencies installed')
    }
    catch {
      p.log.warn('pnpm install failed — run it manually after setup')
    }
  }
  else if (!pnpmAvailable) {
    p.note('pnpm was not found. Install it with:\n  npm install -g pnpm\nThen run pnpm install inside your project.', 'pnpm required')
  }

  // ── 8. Next steps ─────────────────────────────────────────────────────────
  const relDir = dir as string
  const installNote = installDeps ? '' : `\n  pnpm install\n`

  p.note(
    [
      `  cd ${relDir}`,
      installNote,
      '  # Try it locally (a local database is created for you):',
      '  cd apps/nuxflow',
      '  pnpm exec wrangler dev',
      '  # → Visit http://localhost:8787/setup to finish setup',
      '',
      '  # Go live on your Cloudflare account (Workers Paid plan) in one',
      '  # command: it creates the database and storage, deploys, and',
      '  # prints your setup link. Run it from the project folder:',
      '  pnpm nuxflow:install',
      `  # Step by step instead: ${DOCS_URL}`,
      '  # (The .env created here is for local development only.)',
    ].filter(line => line !== undefined).join('\n'),
    'Next steps',
  )

  p.outro(
    `${projectName} is ready!\n\n  Docs   ${DOCS_URL}\n  GitHub ${GITHUB_URL}`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
