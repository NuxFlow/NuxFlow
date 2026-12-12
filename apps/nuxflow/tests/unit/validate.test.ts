import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import type { H3Event } from 'h3'
import { parseBody, parseQuery } from '../../server/utils/validate'

// Auto-import mocks — must be set before any test invokes the functions
;(globalThis as Record<string, unknown>).createError = (opts: { statusCode?: number; message?: string; data?: unknown }) => {
  const err = new Error(opts.message ?? 'Error') as Error & { statusCode: number; data: unknown }
  err.statusCode = opts.statusCode ?? 500
  err.data = opts.data
  return err
}
;(globalThis as Record<string, unknown>).readBody = async (event: Record<string, unknown>) =>
  (event as { _body?: unknown })._body

;(globalThis as Record<string, unknown>).getQuery = (event: Record<string, unknown>) =>
  (event as { _query?: Record<string, string> })._query ?? {}

;(globalThis as Record<string, unknown>).validationError = (message?: string, data?: unknown) => {
  const err = new Error(message ?? 'Validation error') as Error & { statusCode: number; data: unknown }
  err.statusCode = 422
  err.data = data
  throw err
}

const PersonSchema = z.object({
  name: z.string().min(1),
  age: z.number().int().positive(),
})

function mkEvent(body?: unknown, query?: Record<string, string>) {
  return { _body: body, _query: query ?? {} } as unknown as H3Event
}

describe('parseBody', () => {
  it('returns parsed data when body matches schema', async () => {
    const result = await parseBody(mkEvent({ name: 'Alice', age: 30 }), PersonSchema)
    expect(result).toEqual({ name: 'Alice', age: 30 })
  })

  it('throws 422 when body fails validation', async () => {
    await expect(parseBody(mkEvent({ name: '', age: -1 }), PersonSchema)).rejects.toMatchObject({
      statusCode: 422,
    })
  })

  it('throws 422 when body is missing required fields', async () => {
    await expect(parseBody(mkEvent({}), PersonSchema)).rejects.toMatchObject({
      statusCode: 422,
    })
  })

  it('throws 422 when body is undefined', async () => {
    await expect(parseBody(mkEvent(undefined), PersonSchema)).rejects.toMatchObject({
      statusCode: 422,
    })
  })
})

describe('parseQuery', () => {
  it('returns parsed data when query matches schema', () => {
    const StringSchema = z.object({ q: z.string() })
    const result = parseQuery(mkEvent(undefined, { q: 'hello' }), StringSchema)
    expect(result).toEqual({ q: 'hello' })
  })

  it('throws 422 when query fails schema', () => {
    const RequiredSchema = z.object({ page: z.string().regex(/^\d+$/) })
    expect(() => parseQuery(mkEvent(undefined, { page: 'abc' }), RequiredSchema)).toThrow()
  })

  it('coerces query params as expected by schema', () => {
    const Schema = z.object({ limit: z.string().optional() })
    const result = parseQuery(mkEvent(undefined, { limit: '10' }), Schema)
    expect(result.limit).toBe('10')
  })
})

describe('validation messages name the field (QA BUG-018)', () => {
  async function messageFor(schema: z.ZodType, body: unknown): Promise<string> {
    try {
      await parseBody(mkEvent(body), schema)
    }
    catch (err) {
      return (err as Error).message
    }
    throw new Error('expected a validation error')
  }

  it('explains a bad email', async () => {
    expect(await messageFor(z.object({ email: z.email() }), { email: 'a@b' })).toBe('Email: enter a full email address, like name@example.com')
  })

  it('says a missing or empty field is required, with a readable label', async () => {
    expect(await messageFor(z.object({ forwardTo: z.string() }), {})).toBe('Forward to: this is required')
    expect(await messageFor(z.object({ name: z.string().min(1) }), { name: '' })).toBe('Name: this is required')
  })

  it('falls back to the schema message', async () => {
    expect(await messageFor(z.object({ age: z.number().max(3) }), { age: 9 })).toMatch(/^Age: /)
  })
})
