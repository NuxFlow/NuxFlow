/**
 * Retries transient Cloudflare D1 cold-start / post-deploy errors (`D1_ERROR`,
 * `SQLITE_BUSY`, isolate code-update or network reset) on `useDb()` / `useReplicaDb()`.
 *
 * Read-only queries (`SELECT`, `WITH`, `PRAGMA`, `EXPLAIN`) retry on all transient D1
 * errors. Writes only retry when SQLite/D1 guarantees the statement never committed
 * (`database is locked`, `sqlite_busy`, `cannot resolve d1`, `code was updated`,
 * `network connection lost`).
 */

const RAW_STMT = Symbol('nuxflow:rawD1Statement')

type WrappedStatement = D1PreparedStatement & { [RAW_STMT]?: D1PreparedStatement }

const ALWAYS_RETRYABLE_PATTERNS = [
  'database is locked',
  'sqlite_busy',
  'cannot resolve d1',
  'code was updated',
  'network connection lost',
]

const READ_ONLY_RETRYABLE_PATTERNS = [
  'transient',
  'overloaded',
  'timed out',
  'internal error',
  'reset',
]

export interface D1RetryOptions {
  maxRetries?: number
  baseDelayMs?: number
}

function collectErrorText(err: unknown): string {
  const parts: string[] = []
  let current: unknown = err
  for (let depth = 0; depth < 4 && current; depth++) {
    if (current instanceof Error) {
      if (current.message) parts.push(current.message)
      parts.push(String(current))
      current = current.cause
    } else {
      parts.push(String(current))
      break
    }
  }
  return parts.join(' ').toLowerCase()
}

export function isReadOnlySql(query: string): boolean {
  const cleaned = query
    .replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/g, '')
    .trimStart()
  return /^(?:select|with|pragma|explain)\b/i.test(cleaned)
}

export function isTransientD1Error(err: unknown, isRead: boolean): boolean {
  const text = collectErrorText(err)
  if (!text) return false

  if (ALWAYS_RETRYABLE_PATTERNS.some(pattern => text.includes(pattern))) {
    return true
  }

  if (isRead && text.includes('d1_error')) {
    return READ_ONLY_RETRYABLE_PATTERNS.some(pattern => text.includes(pattern))
  }

  return false
}

async function runWithRetry<R>(
  fn: () => Promise<R>,
  isRead: boolean,
  maxRetries: number,
  baseDelayMs: number,
): Promise<R> {
  let attempt = 0
  while (true) {
    try {
      return await fn()
    } catch (err) {
      if (attempt >= maxRetries || !isTransientD1Error(err, isRead)) {
        throw err
      }
      const delayMs = baseDelayMs * (attempt + 1)
      attempt++
      if (delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayMs))
      }
    }
  }
}

function wrapStatement(
  stmt: D1PreparedStatement,
  isRead: boolean,
  maxRetries: number,
  baseDelayMs: number,
): WrappedStatement {
  const wrapped: WrappedStatement = {
    [RAW_STMT]: stmt,
    bind(...values: unknown[]) {
      return wrapStatement(stmt.bind(...values), isRead, maxRetries, baseDelayMs)
    },
    first<T = unknown>(colName?: string) {
      return runWithRetry(
        () => (colName !== undefined ? stmt.first<T>(colName) : stmt.first<T>()),
        isRead,
        maxRetries,
        baseDelayMs,
      ) as Promise<T | null>
    },
    run<T = Record<string, unknown>>() {
      return runWithRetry(() => stmt.run<T>(), isRead, maxRetries, baseDelayMs)
    },
    all<T = Record<string, unknown>>() {
      return runWithRetry(() => stmt.all<T>(), isRead, maxRetries, baseDelayMs)
    },
    raw: ((options?: { columnNames?: boolean }) => runWithRetry<unknown>(
      () => (options?.columnNames ? stmt.raw({ columnNames: true }) : stmt.raw(options as { columnNames?: false })),
      isRead,
      maxRetries,
      baseDelayMs,
    )) as D1PreparedStatement['raw'],
  }
  return wrapped
}

function unwrapStatement(stmt: D1PreparedStatement): D1PreparedStatement {
  return (stmt as WrappedStatement)[RAW_STMT] ?? stmt
}

export function withD1Retry<T extends Pick<D1Database, 'prepare' | 'batch'>>(
  d1: T,
  opts: D1RetryOptions = {},
): T {
  const maxRetries = opts.maxRetries ?? 2
  const baseDelayMs = opts.baseDelayMs ?? 50

  const proxy = {
    prepare(query: string): D1PreparedStatement {
      return wrapStatement(d1.prepare(query), isReadOnlySql(query), maxRetries, baseDelayMs)
    },
    batch<R = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<R>[]> {
      const rawStatements = statements.map(unwrapStatement)
      return runWithRetry(
        () => d1.batch<R>(rawStatements),
        false,
        maxRetries,
        baseDelayMs,
      )
    },
    exec(query: string) {
      const execFn = (d1 as unknown as { exec?: (q: string) => Promise<D1ExecResult> }).exec
      if (!execFn) throw new Error('D1 exec() is not supported on this binding')
      return execFn.call(d1, query)
    },
    dump() {
      const dumpFn = (d1 as unknown as { dump?: () => Promise<ArrayBuffer> }).dump
      if (!dumpFn) throw new Error('D1 dump() is not supported on this binding')
      return dumpFn.call(d1)
    },
    withSession(constraintOrBookmark?: string) {
      const withSessionFn = (d1 as unknown as { withSession?: (c?: string) => D1DatabaseSession }).withSession
      if (!withSessionFn) throw new Error('D1 withSession() is not supported on this binding')
      const session = withSessionFn.call(d1, constraintOrBookmark)
      return withD1Retry(session as unknown as Pick<D1Database, 'prepare' | 'batch'>, opts) as unknown as D1DatabaseSession
    },
  }

  return proxy as unknown as T
}
