// Vitest shim for `h3`: delegates each runtime helper to the globalThis test double
// when set up by tests/helpers/globals.ts or an individual unit test, falling back
// to the real `h3` implementation otherwise. This lets production server code use
// explicit `import { ... } from 'h3'` (required for Nuxt 5 / Nitro v3) without
// breaking existing globalThis test fixtures.

import * as realH3 from '../../node_modules/h3/dist/index.mjs'

type AnyFn = (...args: unknown[]) => unknown

const g = globalThis as Record<string, unknown>

function forward<K extends keyof typeof realH3>(name: K): (typeof realH3)[K] {
  const real = realH3[name]
  if (typeof real !== 'function') return real
  return ((...args: unknown[]) =>
    typeof g[name as string] === 'function'
      ? (g[name as string] as AnyFn)(...args)
      : (real as AnyFn)(...args)) as (typeof realH3)[K]
}

export * from '../../node_modules/h3/dist/index.mjs'

export const appendResponseHeader = forward('appendResponseHeader')
export const defineEventHandler = forward('defineEventHandler')
export const deleteCookie = forward('deleteCookie')
export const getCookie = forward('getCookie')
export const getHeader = forward('getHeader')
export const getHeaders = forward('getHeaders')
export const getMethod = forward('getMethod')
export const getQuery = forward('getQuery')
export const getRequestHeader = forward('getRequestHeader')
export const getRequestHeaders = forward('getRequestHeaders')
export const getRequestIP = forward('getRequestIP')
export const getRequestURL = forward('getRequestURL')
export const getResponseHeader = forward('getResponseHeader')
export const getRouterParam = forward('getRouterParam')
export const parseCookies = forward('parseCookies')
export const readBody = forward('readBody')
export const readFormData = forward('readFormData')
export const readMultipartFormData = forward('readMultipartFormData')
export const readRawBody = forward('readRawBody')
export const readValidatedBody = forward('readValidatedBody')
export const send = forward('send')
export const sendNoContent = forward('sendNoContent')
export const sendRedirect = forward('sendRedirect')
export const sendStream = forward('sendStream')
export const sendWebResponse = forward('sendWebResponse')
export const setCookie = forward('setCookie')
export const setHeader = forward('setHeader')
export const setResponseHeader = forward('setResponseHeader')
export const setResponseHeaders = forward('setResponseHeaders')
export const setResponseStatus = forward('setResponseStatus')
