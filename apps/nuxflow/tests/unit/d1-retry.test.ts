import { describe, expect, it, vi } from 'vitest'
import { isReadOnlySql, isTransientD1Error, withD1Retry } from '../../server/utils/d1-retry'

function makeMockDb(opts: {
  allImpl?: () => Promise<D1Result<Record<string, unknown>>>
  runImpl?: () => Promise<D1Result<Record<string, unknown>>>
  batchImpl?: (stmts: D1PreparedStatement[]) => Promise<D1Result<unknown>[]>
} = {}) {
  const rawStatements: D1PreparedStatement[] = []
  const db = {
    prepare: vi.fn((_query: string) => {
      const stmt: D1PreparedStatement = {
        bind: vi.fn((..._vals: unknown[]) => stmt),
        first: vi.fn(async () => null),
        run: vi.fn(opts.runImpl ?? (async () => ({ success: true, meta: {} as D1Meta, results: [] }))),
        all: vi.fn(opts.allImpl ?? (async () => ({ success: true, meta: {} as D1Meta, results: [] }))),
        raw: vi.fn(async () => []),
      }
      rawStatements.push(stmt)
      return stmt
    }),
    batch: vi.fn(opts.batchImpl ?? (async () => [])),
  }
  return { db, rawStatements }
}

describe('d1-retry', () => {
  it('identifies read-only SQL statements even with leading whitespace or comments', () => {
    expect(isReadOnlySql('SELECT * FROM sites')).toBe(true)
    expect(isReadOnlySql('  -- comment\n  WITH cte AS (SELECT 1) SELECT * FROM cte')).toBe(true)
    expect(isReadOnlySql('PRAGMA table_info(sites)')).toBe(true)
    expect(isReadOnlySql('INSERT INTO sites VALUES (1)')).toBe(false)
    expect(isReadOnlySql('UPDATE sites SET name = ?')).toBe(false)
  })

  it('distinguishes transient vs non-transient D1 errors for reads and writes', () => {
    expect(isTransientD1Error(new Error('SQLITE_BUSY: database is locked'), false)).toBe(true)
    expect(isTransientD1Error(new Error('D1_ERROR: Network connection lost.'), true)).toBe(true)
    expect(isTransientD1Error(new Error('D1_ERROR: Network connection lost.'), false)).toBe(true)
    expect(isTransientD1Error(new Error('D1_ERROR: Storage operation timed out'), true)).toBe(true)
    expect(isTransientD1Error(new Error('D1_ERROR: Storage operation timed out'), false)).toBe(false)
    expect(isTransientD1Error(new Error('UNIQUE constraint failed: sites.domain'), true)).toBe(false)
  })

  it('executes happy-path queries once with zero retries', async () => {
    const { db, rawStatements } = makeMockDb()
    const wrapped = withD1Retry(db, { baseDelayMs: 0 })

    const res = await wrapped.prepare('SELECT 1').bind('a').all()
    expect(res.success).toBe(true)
    expect(rawStatements[0]!.all).toHaveBeenCalledTimes(1)
  })

  it('retries transient read errors and succeeds', async () => {
    let calls = 0
    const { db, rawStatements } = makeMockDb({
      allImpl: async () => {
        calls++
        if (calls === 1) throw new Error('D1_ERROR: Network connection lost.')
        return { success: true, meta: {} as D1Meta, results: [{ ok: 1 }] }
      },
    })
    const wrapped = withD1Retry(db, { baseDelayMs: 0 })

    const res = await wrapped.prepare('SELECT 1').all()
    expect(res.results).toEqual([{ ok: 1 }])
    expect(rawStatements[0]!.all).toHaveBeenCalledTimes(2)
  })

  it('retries SQLITE_BUSY on write queries and succeeds', async () => {
    let calls = 0
    const { db, rawStatements } = makeMockDb({
      runImpl: async () => {
        calls++
        if (calls === 1) throw new Error('SQLITE_BUSY: database is locked')
        return { success: true, meta: {} as D1Meta, results: [] }
      },
    })
    const wrapped = withD1Retry(db, { baseDelayMs: 0 })

    const res = await wrapped.prepare('UPDATE sites SET name = ?').bind('New').run()
    expect(res.success).toBe(true)
    expect(rawStatements[0]!.run).toHaveBeenCalledTimes(2)
  })

  it('does not retry ambiguous D1_ERROR timeouts on writes', async () => {
    const { db, rawStatements } = makeMockDb({
      runImpl: async () => {
        throw new Error('D1_ERROR: Storage operation timed out')
      },
    })
    const wrapped = withD1Retry(db, { baseDelayMs: 0 })

    await expect(wrapped.prepare('INSERT INTO sites VALUES (?)').run()).rejects.toThrow('Storage operation timed out')
    expect(rawStatements[0]!.run).toHaveBeenCalledTimes(1)
  })

  it('does not retry non-transient constraint errors and rethrows after maxRetries', async () => {
    const { db: constraintDb, rawStatements: constraintStmts } = makeMockDb({
      runImpl: async () => {
        throw new Error('UNIQUE constraint failed: sites.domain')
      },
    })
    const wrappedConstraint = withD1Retry(constraintDb, { baseDelayMs: 0 })
    await expect(wrappedConstraint.prepare('INSERT INTO sites VALUES (?)').run()).rejects.toThrow('UNIQUE constraint failed')
    expect(constraintStmts[0]!.run).toHaveBeenCalledTimes(1)

    const { db: busyDb, rawStatements: busyStmts } = makeMockDb({
      allImpl: async () => {
        throw new Error('D1_ERROR: Network connection lost.')
      },
    })
    const wrappedBusy = withD1Retry(busyDb, { maxRetries: 2, baseDelayMs: 0 })
    await expect(wrappedBusy.prepare('SELECT 1').all()).rejects.toThrow('Network connection lost')
    expect(busyStmts[0]!.all).toHaveBeenCalledTimes(3)
  })

  it('unwraps statements in batch() and retries transient batch errors', async () => {
    let calls = 0
    const seenBatches: D1PreparedStatement[][] = []
    const { db, rawStatements } = makeMockDb({
      batchImpl: async (stmts) => {
        seenBatches.push(stmts)
        calls++
        if (calls === 1) throw new Error('SQLITE_BUSY: database is locked')
        return [{ success: true, meta: {} as D1Meta, results: [] }]
      },
    })
    const wrapped = withD1Retry(db, { baseDelayMs: 0 })

    const s1 = wrapped.prepare('UPDATE sites SET name = ?').bind('A')
    const s2 = wrapped.prepare('UPDATE sites SET name = ?').bind('B')
    const result = await wrapped.batch([s1, s2])

    expect(result).toHaveLength(1)
    expect(db.batch).toHaveBeenCalledTimes(2)
    expect(seenBatches[0]).toEqual([rawStatements[0], rawStatements[1]])
  })
})
