# create-nuxflow-app

Scaffold a new [NuxFlow CMS](https://github.com/NuxFlow/NuxFlow) project — edge-native Nuxt 4 + Cloudflare Workers (D1, R2, KV, Workers AI, and Dynamic Workers).

## Usage

```bash
pnpm create nuxflow-app
# or
npm create nuxflow-app
# or
pnpm dlx create-nuxflow-app
```

### Non-interactive flags

```bash
pnpm create nuxflow-app ./my-site --url https://yourdomain.com --no-install
```

- `[dir]`: Target directory (optional, prompted if omitted)
- `--url <siteUrl>`: Production site URL written to `apps/nuxflow/.env`
- `--install` / `--no-install`: Install workspace dependencies with `pnpm`
- `NUXFLOW_TEMPLATE_REF`: Optional env var (branch, tag, or commit) to override the default latest GitHub Release / `main` download target

## Next steps after scaffolding

```bash
cd my-site
# Local dev (auto-provisions local D1):
pnpm dev

# Or deploy live to your Cloudflare account (Workers Paid plan) in one command:
pnpm nuxflow:install
```
