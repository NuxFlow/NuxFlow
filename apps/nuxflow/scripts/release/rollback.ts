// pnpm ring:rollback — roll back a release ring or specific target via Wrangler.
//
//   --ring <1|2>      roll back all targets in that ring
//   --target <name>   roll back a single named target in release-targets.json
//   --to <versionId>  roll back to a specific Cloudflare Worker version ID
//   --dry-run         show what would happen; change nothing
//   --yes             don't ask for confirmation
import { parseFlags } from './lib'
import {
  checkTarget,
  confirm,
  describeTargets,
  fail,
  heading,
  loadTargets,
  rollbackTarget,
  runMain,
} from './shell'

const HELP = `pnpm ring:rollback [--ring 1|2] [--target <name>] [--to <versionId>] [--dry-run] [--yes]

Rolls back Cloudflare Workers deployments in apps/nuxflow/release-targets.json using
\`wrangler rollback\`. Note: D1 schema migrations cannot be automatically rolled back.`

runMain(async () => {
  const flags = parseFlags(process.argv.slice(2), ['dryRun', 'yes', 'ring', 'target', 'to'])
  if (flags.help) return console.log(HELP)

  const allTargets = loadTargets()
  let targets = allTargets

  if (flags.ring) {
    const ringNum = Number(flags.ring)
    if (ringNum !== 1 && ringNum !== 2) fail(`Invalid --ring "${flags.ring}". Use 1 or 2.`)
    targets = targets.filter(t => t.ring === ringNum)
  }
  if (flags.target) {
    targets = targets.filter(t => t.name === flags.target)
    if (!targets.length) fail(`No deployment named "${flags.target}" in release-targets.json.`)
  }
  if (!flags.ring && !flags.target) {
    fail('Specify --ring <1|2> or --target <name> so you do not accidentally roll back everything.')
  }
  if (!targets.length) fail('No matching deployments found in release-targets.json.')

  heading('Rollback plan')
  console.log(`Targets:\n${describeTargets(targets)}`)
  if (flags.to) console.log(`Version: ${flags.to}`)
  console.log('Warning: Wrangler rollback reverts Worker code only; D1 migrations are not undone.')

  if (flags.dryRun) {
    console.log('\nDry run: nothing was rolled back.')
    return
  }

  await confirm(`Roll back ${targets.length} deployment${targets.length === 1 ? '' : 's'}?`, flags.yes)

  const failed = targets.filter(t => !rollbackTarget(t, flags.to || undefined))
  if (failed.length) {
    fail(`Rollback failed for: ${failed.map(t => t.name).join(', ')}.`)
  }

  heading('Checks')
  for (const t of targets) console.log(await checkTarget(t))
})
