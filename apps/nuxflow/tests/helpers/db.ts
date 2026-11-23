/**
 * Test database factory.
 * Creates a fresh file-based SQLite database, runs all Drizzle migrations in
 * order, and exposes a Drizzle instance that integration tests can use via
 * getCurrentTestDb().
 */

import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { sql } from 'drizzle-orm'
import * as schema from '@nuxflow/db/schema'
import { readdir, readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { recordStatement, serverCaller } from './tenant-query-guard'

export type TestDb = ReturnType<typeof drizzle<typeof schema>>

let _currentDb: TestDb | null = null
let _currentDbPath: string | null = null
let _currentClient: ReturnType<typeof createClient> | null = null
// One watched instance per server call site, over the same client as _currentDb.
const _watchedDbs = new Map<string, TestDb>()

/**
 * The current test database. When server code asks for it (through the mocked
 * `useDb()`), it gets an instance whose every statement goes through the tenant query
 * guard (tests/helpers/tenant-query-guard.ts); test code itself gets the plain one.
 */
export function getCurrentTestDb(): TestDb {
  if (!_currentDb || !_currentClient) throw new Error('Test DB not initialized — call initTestDb() in beforeAll()')
  const caller = serverCaller()
  if (!caller) return _currentDb
  let watched = _watchedDbs.get(caller)
  if (!watched) {
    watched = drizzle(_currentClient, { schema, logger: { logQuery: (q, params) => recordStatement(q, caller, params) } })
    _watchedDbs.set(caller, watched)
  }
  return watched
}

/**
 * Creates a fresh in-memory-backed SQLite file, runs all migrations and
 * returns the Drizzle instance. Call in beforeAll(); call teardownTestDb() in afterAll().
 */
export async function initTestDb(): Promise<TestDb> {
  const dbPath = join(tmpdir(), `nuxflow-test-${randomUUID()}.db`)
  const dbUrl = `file:${dbPath.replace(/\\/g, '/')}`

  const client = createClient({ url: dbUrl })
  const db = drizzle(client, { schema })

  // libSQL defaults FK enforcement OFF, unlike real D1, which always enforces it
  // (equivalent to PRAGMA foreign_keys=ON, with no way to disable it — see the
  // migrations note in CLAUDE.md). Without this, a test asserting "deleting X cascades
  // to Y" via a schema-level onDelete rule (rather than explicit application code) could
  // never actually catch a regression, since the test DB wouldn't enforce or cascade
  // anything even if the schema said to.
  await db.run(sql`PRAGMA foreign_keys = ON`)

  await runMigrations(db)

  _currentDb = db
  _currentDbPath = dbPath
  _currentClient = client
  _watchedDbs.clear()
  return db
}

export async function teardownTestDb(): Promise<void> {
  _currentDb = null
  _currentClient = null
  _watchedDbs.clear()
  if (_currentDbPath) {
    await unlink(_currentDbPath).catch(() => {})
    _currentDbPath = null
  }
}

// ---------------------------------------------------------------------------
// Internal
// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../../../packages/db/migrations', import.meta.url),
)

async function runMigrations(db: TestDb): Promise<void> {
  const files = (await readdir(MIGRATIONS_DIR))
    .filter(f => f.endsWith('.sql') && !f.startsWith('meta'))
    .sort()

  await db.run(sql`
    CREATE TABLE IF NOT EXISTS _nuxflow_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TEXT DEFAULT (datetime('now')) NOT NULL
    )
  `)

  for (const file of files) {
    const content = await readFile(join(MIGRATIONS_DIR, file), 'utf-8')
    const statements = content
      .split('--> statement-breakpoint')
      .map(s => s.trim())
      .filter(Boolean)

    for (const stmt of statements) {
      try {
        await db.run(sql.raw(stmt))
      } catch (err) {
        const msg = String(err).toLowerCase()
        const causeMsg = err instanceof Error && err.cause ? String(err.cause).toLowerCase() : ''
        if (
          msg.includes('already exists') ||
          msg.includes('duplicate column') ||
          causeMsg.includes('already exists') ||
          causeMsg.includes('duplicate column')
        ) {
          continue
        }
        throw err
      }
    }

    await db.run(sql`INSERT OR IGNORE INTO _nuxflow_migrations (filename) VALUES (${file})`)
  }
}
