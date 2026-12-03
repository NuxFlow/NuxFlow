# @nuxflow/cli

Official CLI for [NuxFlow CMS](https://github.com/NuxFlow/NuxFlow) — scaffold, build, sign, and deploy dynamic Cloudflare Worker plugins and CSS themes.

## Installation

```bash
pnpm add -g @nuxflow/cli
# or run without installing globally:
npx @nuxflow/cli --help
```

## Authentication

Commands that talk to a live NuxFlow site authenticate with an API key (**Admin → Settings → API keys** with `manage:plugins` and/or `manage:themes`):

```bash
export NUXFLOW_SITE=https://your-site.com
export NUXFLOW_API_KEY=nf_...
```

(`--site` and `--api-key` flags are also supported.)

## Commands

### Dynamic Plugins
- `nuxflow plugin create` — Scaffold a new dynamic plugin (`--name`, `--description`, `--yes`)
- `nuxflow plugin keygen` — Generate an ML-DSA-87 publisher keypair
- `nuxflow plugin build` — Bundle server Worker + client bundle and compute SHA-256 checksums
- `nuxflow plugin pack` — Write a signed JSON bundle (`dist/plugin.signed.json`) for manual Admin UI upload
- `nuxflow plugin deploy` — Install the plugin on a site
- `nuxflow plugin update` — Update an installed plugin in place
- `nuxflow plugin list` — List installed plugins (`--json`)
- `nuxflow plugin remove [id]` — Uninstall a plugin

### CSS Themes
- `nuxflow theme create` — Scaffold a new CSS theme (`--name`, `--yes`)
- `nuxflow theme deploy` — Upload a theme (and optional `demo.json`, `images/`, `preview.*`)
- `nuxflow theme update` — Push updated CSS to an existing theme
- `nuxflow theme list` — List installed themes (`--json`)
- `nuxflow theme pull [id]` — Download a deployed theme's CSS to `theme.css`
- `nuxflow theme activate [id]` — Activate a deployed theme
- `nuxflow theme remove [id]` — Delete a deployed theme (`--delete-demo`)
