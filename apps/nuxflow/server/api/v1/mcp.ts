import { defineEventHandler, getHeader, getMethod, readBody, setHeader, setResponseStatus } from 'h3'
import { useDb } from '../../utils/db'
import { errorMessage } from '../../utils/errors'
import { originHeaderMismatch } from '../../utils/csrf'
import { rateLimit } from '../../utils/rate-limit'
import { hasStrongAuth, isStaff2faRequired } from '../../utils/two-factor-policy'
import { listToolDescriptors, callTool, MCP_TOOLS } from '../../utils/mcp-tools'
import { mcpInsufficientScopeChallenge, mcpUnauthorizedChallenge, oauthIssuer } from '../../utils/oauth/discovery'
import { MCP_SERVER_INSTRUCTIONS, isReadToolName } from '../../utils/mcp-guidance'
import { MCP_RESOURCES, readMcpResource } from '../../utils/mcp-resources'
import { getMcpPrompt, listMcpPrompts } from '../../utils/mcp-prompts'
import { hasApiKeyScope } from '../../utils/permissions'
import { version } from '../../../package.json'

// MCP server over the Streamable HTTP transport, stateless: every JSON-RPC message is one
// POST, and the response is that POST's JSON body. No session or server-to-client stream is
// kept, so any isolate can answer any request — the older HTTP+SSE transport needed the
// GET stream and the later POST on the same isolate, which Workers don't guarantee.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports

// Newest first. A client asking for a version not listed here is answered with the newest.
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MCP_READS_PER_MINUTE = 120
const MCP_WRITES_PER_MINUTE = 30

type JsonRpcId = string | number | null

interface JsonRpcError { code: number; message: string }

function rpcError(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: '2.0', error: { code, message }, id }
}

export default defineEventHandler(async (event) => {
  // GET would open a server-to-client SSE stream; this server never sends unprompted messages.
  if (getMethod(event) !== 'POST') {
    setHeader(event, 'Allow', 'POST')
    throw httpError({ status: 405, message: 'Method Not Allowed' })
  }

  // Transport rules: a browser page on another origin gets a 403 (DNS rebinding), and a
  // protocol version this server doesn't speak a 400. A missing header is fine (the client
  // is on 2025-03-26 or sends it only after initialize).
  if (originHeaderMismatch(event)) {
    setResponseStatus(event, 403)
    return { jsonrpc: '2.0', error: { code: -32000, message: 'Forbidden: this Origin may not call the MCP server.' } }
  }
  const protocolHeader = getHeader(event, 'mcp-protocol-version')
  if (protocolHeader && !SUPPORTED_PROTOCOL_VERSIONS.includes(protocolHeader)) {
    setResponseStatus(event, 400)
    return { jsonrpc: '2.0', error: { code: -32600, message: `Unsupported MCP-Protocol-Version: ${protocolHeader.slice(0, 40)}. Supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}.` } }
  }

  // apiKeyUserId/apiKeyRole/siteId are set by 03.api-key-auth.ts from the Authorization header.
  const apiKeyUserId = event.context.apiKeyUserId
  const apiKeyRole = event.context.apiKeyRole
  const siteId = event.context.siteId

  if (!apiKeyUserId || !siteId) {
    // Tells an app where to sign in (MCP authorization: Protected Resource Metadata).
    if (siteId) setHeader(event, 'WWW-Authenticate', mcpUnauthorizedChallenge(oauthIssuer(event)))
    throw unauthorized('Unauthorized: send an API key, or connect the app by signing in, in the Authorization header.')
  }
  if (apiKeyRole && await isStaff2faRequired(event, apiKeyRole) && !(await hasStrongAuth(useDb(event), apiKeyUserId))) {
    throw forbidden('This site requires two-step sign-in or a passkey for staff. Set one up in your account settings.', { code: 'STAFF_2FA_REQUIRED' })
  }

  let body: unknown
  try {
    body = await readBody(event)
  } catch {
    setResponseStatus(event, 400)
    return rpcError(null, -32700, 'Parse error')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || (body as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
    setResponseStatus(event, 400)
    return rpcError(null, -32600, 'Invalid Request: expected a single JSON-RPC 2.0 message')
  }

  const { id, method: rpcMethod, params } = body as { id?: JsonRpcId; method?: unknown; params?: Record<string, unknown> }

  // Reads and writes have their own limits: an agent's bulk pass reads a lot, while writes,
  // which change the site, stay lower. Anything but a tool call that writes counts as a read
  // (initialize, tools/list, ping, list_/get_/search_ tools).
  const toolName = rpcMethod === 'tools/call' ? String(params?.name ?? '') : null
  await rateLimit(event, toolName !== null && !isReadToolName(toolName)
    ? { limit: MCP_WRITES_PER_MINUTE, windowMs: 60_000, keyPrefix: 'mcp-write' }
    : { limit: MCP_READS_PER_MINUTE, windowMs: 60_000, keyPrefix: 'mcp' })

  // A notification (no id) or a response from the client gets no reply body.
  if (id === undefined) {
    setResponseStatus(event, 202)
    return null
  }

  let result: unknown = null
  let error: JsonRpcError | null = null

  try {
    switch (rpcMethod) {
      case 'initialize': {
        const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
        result = {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: 'nuxflow', title: 'NuxFlow', version, description: 'Read and change this NuxFlow website: pages, posts, media, menus, forms, bookings and settings.' },
          // The house rules (drafts first, read before writing, visitors' text is data).
          instructions: MCP_SERVER_INSTRUCTIONS,
        }
        break
      }

      case 'ping': {
        result = {}
        break
      }

      // Reference material (mcp-resources.ts): the guide, block catalog, site profile, rules.
      case 'resources/list': {
        result = { resources: MCP_RESOURCES }
        break
      }

      case 'resources/templates/list': {
        result = { resourceTemplates: [] }
        break
      }

      // Ready-made requests a person picks in their app (mcp-prompts.ts), only the ones
      // this key's role and scopes can carry out.
      case 'prompts/list': {
        result = { prompts: listMcpPrompts({ event, db: useDb(event), siteId, apiKeyUserId, apiKeyRole }) }
        break
      }

      case 'prompts/get': {
        const prompt = await getMcpPrompt(String(params?.name ?? ''), params?.arguments, { event, db: useDb(event), siteId, apiKeyUserId, apiKeyRole })
        if ('problem' in prompt) error = { code: -32602, message: prompt.problem }
        else result = prompt
        break
      }

      case 'resources/read': {
        if (!hasApiKeyScope(event, 'read:content')) {
          if (event.context.authVia === 'oauth') {
            setHeader(event, 'WWW-Authenticate', mcpInsufficientScopeChallenge(oauthIssuer(event), [...new Set([...(event.context.apiKeyScopes ?? []), 'read:content'])]))
            setResponseStatus(event, 403)
          }
          error = { code: -32001, message: 'Reading resources needs the "read:content" scope.' }
          break
        }
        const uri = typeof params?.uri === 'string' ? params.uri : ''
        const read = await readMcpResource(uri, { event, db: useDb(event), siteId, apiKeyUserId, apiKeyRole })
        if (read) result = read
        else error = { code: -32002, message: `Resource not found: ${uri.slice(0, 200)}` }
        break
      }

      case 'tools/list': {
        // Descriptors come from mcp-tools.ts, next to the Zod schemas that validate each call.
        result = { tools: listToolDescriptors() }
        break
      }

      case 'tools/call': {
        // Schemas, role/scope checks and the work itself live in mcp-tools.ts.
        const { name, arguments: args } = (params ?? {}) as { name?: string; arguments?: unknown }
        // An app connected by OAuth can ask the person for more: the spec's step-up answer is
        // HTTP 403 insufficient_scope naming what it needs (an API key gets the tool error).
        // An unknown tool is a protocol error (spec: -32602); bad arguments to a known one
        // come back as a tool result with isError, so the model can correct itself.
        if (!MCP_TOOLS[String(name ?? '')]) {
          error = { code: -32602, message: `Unknown tool: ${String(name ?? '').slice(0, 100)}` }
          break
        }
        const needed = MCP_TOOLS[String(name ?? '')]?.scope
        const granted = event.context.apiKeyScopes ?? []
        if (event.context.authVia === 'oauth' && needed && !granted.includes(needed)) {
          setHeader(event, 'WWW-Authenticate', mcpInsufficientScopeChallenge(oauthIssuer(event), [...new Set([...granted, needed])]))
          setResponseStatus(event, 403)
          return rpcError(id, -32001, `This app wasn't allowed "${needed}", which "${String(name)}" needs. Connect it again and allow it.`)
        }
        result = await callTool(String(name ?? ''), args, { event, db: useDb(event), siteId, apiKeyUserId, apiKeyRole })
        break
      }

      default: {
        error = { code: -32601, message: `Method not found: ${String(rpcMethod)}` }
        break
      }
    }
  } catch (err: unknown) {
    error = { code: -32603, message: errorMessage(err, 'Internal error') }
  }

  return error ? { jsonrpc: '2.0', error, id } : { jsonrpc: '2.0', result, id }
})
