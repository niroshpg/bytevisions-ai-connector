// A small, dependency-free MCP server over Streamable HTTP for a Lambda Function URL. It is stateless:
// every POST carries one JSON-RPC message and gets a JSON answer, no SSE stream is offered (GET and
// DELETE get 405, which the transport allows). The same endpoint works as a Claude custom connector,
// a ChatGPT app (Apps SDK, which speaks MCP) and a Grok custom connector.
import { TOOL_DEFINITIONS, callTool } from './tools.mjs';

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26']);
export const SERVER_INFO = Object.freeze({ name: 'bytevisions', title: 'Byte Visions Wall Art', version: '0.1.0' });
export const MAX_BODY_BYTES = 64 * 1024;

const INSTRUCTIONS = 'Byte Visions is an Australian online store selling made-to-order canvas wall art: ready-made pieces, '
  + 'and canvases or paper prints of the shopper\'s own photo. It sells to Australia, the United States and Canada. '
  + 'Pass the shopper\'s country (AU, US or CA) to every tool when you know it; it sets the store address, the currency and what is offered. '
  + 'Prices include delivery within that country. Paper prints are sold in Australia only. '
  + 'For someone\'s own photo, read its pixel size and call check_photo_fit before suggesting a size. '
  + 'Whenever you suggest a product, size or finish, include its product page link from the tool result as a clickable link. '
  + 'Never only name the store or its website, and never type a store address yourself: use the links the tools return. '
  + 'make_order_link gives the link with the chosen size and finish selected. The shopper reviews it, uploads any photo and pays on the store. '
  + 'These tools never take payment or place orders.';

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

// JSON-RPC error codes
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/** Which assistant is calling, from initialize's clientInfo.name, as a UTM-safe word. */
export function clientSource(name) {
  const value = String(name || '').toLowerCase();
  if (value.includes('claude') || value.includes('anthropic')) return 'claude';
  if (value.includes('openai') || value.includes('chatgpt')) return 'chatgpt';
  if (value.includes('grok') || value.includes('xai')) return 'grok';
  const slug = value.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return slug || 'ai-assistant';
}

/**
 * Session ids carry only the calling assistant's source word plus randomness, so the server stays
 * stateless and later calls can still tag links with the right utm_source. No personal data.
 */
export function newSessionId(source, randomHex) {
  return `bv1-${source}-${randomHex}`;
}

export function sourceFromSessionId(sessionId) {
  const match = /^bv1-([a-z0-9-]{1,24})-[0-9a-f]{16,64}$/.exec(String(sessionId || ''));
  return match ? match[1] : 'ai-assistant';
}

export function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function respond(statusCode, payload, headers = {}) {
  return {
    statusCode,
    headers: { ...JSON_HEADERS, ...headers },
    body: payload === undefined ? '' : JSON.stringify(payload)
  };
}

function header(event, name) {
  const headers = event?.headers || {};
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

function readBody(event) {
  const raw = event?.body || '';
  return event?.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
}

/**
 * Builds the Lambda handler. Everything external is injected so tests run without AWS or network.
 * @param {{ catalog: object, fetch?: Function, randomHex?: () => string, log?: Function }} deps
 */
// OpenAI's domain check: GET <MCP host>/.well-known/openai-apps-challenge must return the token from the
// OpenAI Platform as plain text. The token is set at deploy time (OPENAI_APPS_CHALLENGE); unset, the path is a 404.
export const OPENAI_CHALLENGE_PATH = '/.well-known/openai-apps-challenge';
const CHALLENGE_TOKEN = /^[!-~]{1,512}$/; // printable ASCII, no spaces

function requestPath(event) {
  return event?.rawPath || event?.requestContext?.http?.path?.split('?')[0] || event?.path || '/';
}

export function createMcpHandler({ catalog, fetch: fetchImpl = globalThis.fetch, randomHex, log = () => {}, openaiChallenge = '' }) {
  if (!catalog?.storeUrl) throw new Error('createMcpHandler needs the connector catalog');
  if (typeof randomHex !== 'function') throw new Error('createMcpHandler needs randomHex');
  const challenge = CHALLENGE_TOKEN.test(openaiChallenge) ? openaiChallenge : '';

  async function handleMessage(message, event) {
    const { id, method, params } = message;
    const isNotification = id === undefined;

    if (method === 'initialize') {
      const source = clientSource(params?.clientInfo?.name);
      const protocolVersion = negotiateProtocolVersion(params?.protocolVersion);
      log('initialize', { source, protocolVersion });
      return {
        payload: rpcResult(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS
        }),
        headers: { 'mcp-session-id': newSessionId(source, randomHex()) }
      };
    }
    if (isNotification) return { payload: undefined };
    if (method === 'ping') return { payload: rpcResult(id, {}) };
    if (method === 'tools/list') return { payload: rpcResult(id, { tools: TOOL_DEFINITIONS }) };
    if (method === 'tools/call') {
      const name = params?.name;
      if (typeof name !== 'string') return { payload: rpcError(id, INVALID_PARAMS, 'tools/call needs a tool name') };
      if (params.arguments !== undefined && (typeof params.arguments !== 'object' || params.arguments === null || Array.isArray(params.arguments))) {
        return { payload: rpcError(id, INVALID_PARAMS, 'tools/call arguments must be an object') };
      }
      const source = sourceFromSessionId(header(event, 'mcp-session-id'));
      const result = await callTool(name, params.arguments, { catalog, fetch: fetchImpl, source, log });
      if (!result) return { payload: rpcError(id, INVALID_PARAMS, `Unknown tool: ${name}`) };
      log('tool_call', { tool: name, source, isError: Boolean(result.isError) });
      return { payload: rpcResult(id, result) };
    }
    // Optional list methods some clients probe; this server offers none of them.
    if (method === 'resources/list') return { payload: rpcResult(id, { resources: [] }) };
    if (method === 'resources/templates/list') return { payload: rpcResult(id, { resourceTemplates: [] }) };
    if (method === 'prompts/list') return { payload: rpcResult(id, { prompts: [] }) };
    return { payload: rpcError(id, METHOD_NOT_FOUND, `Method not found: ${method}`) };
  }

  return async function handler(event) {
    const method = event?.requestContext?.http?.method || event?.httpMethod || 'GET';
    if (requestPath(event) === OPENAI_CHALLENGE_PATH && (method === 'GET' || method === 'HEAD')) {
      if (!challenge) return { statusCode: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Not found' };
      return { statusCode: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, body: method === 'HEAD' ? '' : challenge };
    }
    if (method === 'OPTIONS') return { statusCode: 204, headers: { allow: 'POST, OPTIONS' }, body: '' };
    if (method !== 'POST') return respond(405, rpcError(null, INVALID_REQUEST, 'Use POST for MCP requests.'), { allow: 'POST, OPTIONS' });

    const raw = readBody(event);
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return respond(413, rpcError(null, INVALID_REQUEST, 'Request too large'));

    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return respond(400, rpcError(null, PARSE_ERROR, 'Body must be JSON'));
    }
    if (Array.isArray(message)) return respond(400, rpcError(null, INVALID_REQUEST, 'Send one JSON-RPC message per request'));
    if (!message || message.jsonrpc !== '2.0') return respond(400, rpcError(null, INVALID_REQUEST, 'Not a JSON-RPC 2.0 message'));

    // A response or notification from the client needs no answer.
    if (typeof message.method !== 'string') return { statusCode: 202, headers: {}, body: '' };

    const { payload, headers } = await handleMessage(message, event);
    if (payload === undefined) return { statusCode: 202, headers: {}, body: '' };
    return respond(200, payload, headers);
  };
}
