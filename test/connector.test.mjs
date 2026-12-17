import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  clientSource,
  createMcpHandler,
  negotiateProtocolVersion,
  sourceFromSessionId
} from '../src/mcp.mjs';
import { TOOL_DEFINITIONS, evaluateFit, storeLink } from '../src/tools.mjs';

// Runs without AWS or network: the storefront is a stubbed fetch.

const catalog = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url), 'utf8'));
const fixtures = JSON.parse(readFileSync(new URL('./fit-fixtures.json', import.meta.url), 'utf8'));
const CANVAS = 'your-photo-on-canvas';
const ART = catalog.editions[0].artworks[0].handle;

function storefront(products = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const match = /\/products\/([^/]+)\.js$/.exec(new URL(url).pathname);
    const product = match && products[match[1]];
    if (!product) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => product };
  };
  return { fetchImpl, calls };
}

const canvasProduct = {
  title: 'Your Photo on Canvas',
  options: [{ name: 'Size' }, { name: 'Finish' }],
  variants: [
    { id: 111, title: '16 × 12 in / Unframed', options: ['16 × 12 in', 'Unframed'], price: 10000, available: true },
    { id: 222, title: '24 × 18 in / Black frame', options: ['24 × 18 in', 'Black frame'], price: 22500, available: false }
  ]
};

function handlerWith(products = { [CANVAS]: canvasProduct }) {
  const { fetchImpl, calls } = storefront(products);
  const handler = createMcpHandler({ catalog, fetch: fetchImpl, randomHex: () => 'a'.repeat(32) });
  return { handler, calls };
}

function post(message, headers = {}) {
  return { requestContext: { http: { method: 'POST' } }, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(message) };
}

async function call(handler, name, args, sessionId = 'bv1-claude-' + 'b'.repeat(32)) {
  const response = await handler(post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }, { 'mcp-session-id': sessionId }));
  assert.equal(response.statusCode, 200);
  return JSON.parse(response.body).result;
}

test('catalog.json has the three photo products and the editions', () => {
  assert.deepEqual(catalog.photoProducts.map((product) => product.kind), ['canvas', 'canvas-set', 'rolled-print']);
  assert.ok(catalog.editions.length > 0);
  assert.ok(catalog.editions.every((edition) => edition.artworks.length > 0));
  assert.match(catalog.storeUrl, /^https:\/\//);
});

test('the fit check agrees with the store product page for every size', () => {
  assert.ok(fixtures.cases.length > 0);
  for (const expected of fixtures.cases) {
    const product = catalog.photoProducts.find((item) => item.kind === expected.kind);
    const size = product?.sizes.find((item) => item.key === expected.size);
    assert.ok(size, `${expected.kind} ${expected.size} is in catalog.json`);
    const actual = evaluateFit({ width: expected.width, height: expected.height }, size, catalog.quality);
    assert.deepEqual(actual, { tier: expected.tier, effectivePpi: expected.effectivePpi }, `${expected.kind} ${expected.size} ${expected.width}x${expected.height}`);
  }
});

test('initialize negotiates the protocol and issues a session id naming the assistant', async () => {
  const { handler } = handlerWith();
  const response = await handler(post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-ai', version: '1' }, capabilities: {} } }));
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.result.protocolVersion, '2025-06-18');
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(response.headers['mcp-session-id'], 'bv1-claude-' + 'a'.repeat(32));

  const unknown = await handler(post({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }));
  assert.equal(JSON.parse(unknown.body).result.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);
  assert.equal(negotiateProtocolVersion('2025-03-26'), '2025-03-26');
});

test('assistant names map to utm sources', () => {
  assert.equal(clientSource('claude-ai'), 'claude');
  assert.equal(clientSource('openai-mcp'), 'chatgpt');
  assert.equal(clientSource('Grok Connector'), 'grok');
  assert.equal(clientSource('Some Other Client!'), 'some-other-client');
  assert.equal(clientSource(''), 'ai-assistant');
  assert.equal(sourceFromSessionId('bv1-grok-' + 'c'.repeat(32)), 'grok');
  assert.equal(sourceFromSessionId('forged<script>'), 'ai-assistant');
});

test('notifications get 202, other HTTP methods 405, bad bodies 400', async () => {
  const { handler } = handlerWith();
  assert.equal((await handler(post({ jsonrpc: '2.0', method: 'notifications/initialized' }))).statusCode, 202);
  assert.equal((await handler({ requestContext: { http: { method: 'GET' } }, headers: {} })).statusCode, 405);
  assert.equal((await handler({ requestContext: { http: { method: 'POST' } }, headers: {}, body: '{nope' })).statusCode, 400);
  assert.equal((await handler(post([{ jsonrpc: '2.0', id: 1, method: 'ping' }]))).statusCode, 400);
  assert.equal((await handler({ requestContext: { http: { method: 'POST' } }, headers: {}, body: 'x'.repeat(70000) })).statusCode, 413);
  const missing = JSON.parse((await handler(post({ jsonrpc: '2.0', id: 3, method: 'nope' }))).body);
  assert.equal(missing.error.code, -32601);
});

test('tools/list offers four read-only tools', async () => {
  const { handler } = handlerWith();
  const body = JSON.parse((await handler(post({ jsonrpc: '2.0', id: 4, method: 'tools/list' }))).body);
  assert.deepEqual(body.result.tools.map((tool) => tool.name), ['check_photo_fit', 'browse_wall_art', 'get_product_options', 'make_order_link']);
  for (const tool of TOOL_DEFINITIONS) {
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.equal(tool.annotations.openWorldHint, false, tool.name);
  }
});

test('check_photo_fit reports tiers for a 12 MP phone photo', async () => {
  const { handler } = handlerWith();
  const result = await call(handler, 'check_photo_fit', { width_px: 4032, height_px: 3024, product: 'canvas' });
  const sizes = result.structuredContent.products[0].sizes;
  assert.equal(sizes.find((size) => size.key === '12x9').tier, 'ready');
  assert.equal(sizes.find((size) => size.key === '16x12').tier, 'enhance');
  assert.equal(sizes.find((size) => size.key === '16x12').effectivePpi, 252);
  assert.equal(result.structuredContent.products[0].largestSharpSize, '12 × 9 in');
  assert.match(result.content[0].text, /\[Your Photo on Canvas\]\(https:\/\/[^)]+\/products\/your-photo-on-canvas\?[^)]*utm_source=claude[^)]*\): prints well up to/);
  assert.equal(new URL(result.structuredContent.products[0].url).pathname, '/products/your-photo-on-canvas');
});

test('check_photo_fit blocks photos under the minimum short edge and rejects bad input', async () => {
  const { handler } = handlerWith();
  const small = await call(handler, 'check_photo_fit', { width_px: 1600, height_px: 1000 });
  assert.ok(small.structuredContent.products.every((product) => product.sizes.every((size) => size.tier === 'blocked')));
  const bad = await call(handler, 'check_photo_fit', { width_px: '4032', height_px: 3024 });
  assert.equal(bad.isError, true);
});

test('browse_wall_art filters by words and tags links with the assistant', async () => {
  const { handler } = handlerWith();
  const all = await call(handler, 'browse_wall_art', {});
  const total = catalog.editions.reduce((sum, edition) => sum + edition.artworks.length, 0);
  assert.equal(all.structuredContent.pieces.length, total);
  const abstract = await call(handler, 'browse_wall_art', { query: 'abstract' });
  assert.ok(abstract.structuredContent.pieces.length > 0);
  assert.ok(abstract.structuredContent.pieces.every((piece) => piece.collection.toLowerCase().includes('abstract') || piece.title.toLowerCase().includes('abstract')));
  const url = new URL(all.structuredContent.pieces[0].url);
  assert.equal(url.origin, catalog.storeUrl);
  assert.equal(url.searchParams.get('utm_source'), 'claude');
  assert.equal(url.searchParams.get('utm_medium'), 'ai-connector');
  const none = await call(handler, 'browse_wall_art', { query: 'zzzz-no-match' });
  assert.equal(none.structuredContent.pieces.length, 0);
  assert.match(none.content[0].text, /own photo/);
});

test('browse_wall_art finds pieces by their collection and by everyday words', async () => {
  const { handler } = handlerWith();
  const coast = catalog.editions.find((edition) => edition.collectionHandle.includes('coast')).artworks.map((a) => a.handle).sort();
  for (const query of ['beach', 'Beaches', 'ocean', 'coastal canvas', 'beach wall art for my bedroom']) {
    const result = await call(handler, 'browse_wall_art', { query });
    assert.deepEqual(result.structuredContent.pieces.map((piece) => piece.handle).sort(), coast, query);
  }
  const night = await call(handler, 'browse_wall_art', { query: 'starry night' });
  assert.ok(night.structuredContent.pieces.length > 0);
  assert.ok(night.structuredContent.pieces.every((piece) => piece.collection === 'Edition 01'));
  const modern = await call(handler, 'browse_wall_art', { query: 'modern art for a bedroom' });
  assert.ok(modern.structuredContent.pieces.length > 0);
  assert.ok(modern.structuredContent.pieces.every((piece) => piece.collection === 'Abstract'));
  const generic = await call(handler, 'browse_wall_art', { query: 'canvas wall art' });
  const total = catalog.editions.reduce((sum, edition) => sum + edition.artworks.length, 0);
  assert.equal(generic.structuredContent.pieces.length, total);
  assert.equal(generic.structuredContent.pieces[0].haystack, undefined);
});

test('get_product_options reads live variants and refuses unknown handles without fetching', async () => {
  const { handler, calls } = handlerWith();
  const result = await call(handler, 'get_product_options', { handle: CANVAS });
  assert.equal(result.structuredContent.variants.length, 2);
  assert.deepEqual(result.structuredContent.variants[0].options, { Size: '16 × 12 in', Finish: 'Unframed' });
  assert.match(result.content[0].text, /AUD 100\.00/);
  const variantUrl = new URL(result.structuredContent.variants[0].url);
  assert.equal(variantUrl.pathname, `/products/${CANVAS}`);
  assert.equal(variantUrl.searchParams.get('variant'), String(result.structuredContent.variants[0].id));
  assert.match(result.content[0].text, /\]\(https:\/\/[^)]+variant=/);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]).pathname, `/products/${CANVAS}.js`);

  const refused = await call(handler, 'get_product_options', { handle: 'some-other-shop-product' });
  assert.equal(refused.isError, true);
  assert.equal(calls.length, 1);
});

test('make_order_link selects the variant and never builds a cart or checkout link', async () => {
  const { handler } = handlerWith();
  const result = await call(handler, 'make_order_link', { handle: CANVAS, variant_id: 111 }, 'bv1-chatgpt-' + 'd'.repeat(32));
  const url = new URL(result.structuredContent.url);
  assert.equal(url.pathname, `/products/${CANVAS}`);
  assert.equal(url.searchParams.get('variant'), '111');
  assert.equal(url.searchParams.get('utm_source'), 'chatgpt');
  assert.doesNotMatch(result.structuredContent.url, /\/cart|\/checkout/);
  assert.match(result.content[0].text, /uploads their photo/);
  assert.match(result.content[0].text, /^Order link: \[[^\]]+\]\(https:\/\//);

  const wrong = await call(handler, 'make_order_link', { handle: CANVAS, variant_id: 999 });
  assert.equal(wrong.isError, true);
  const bare = await call(handler, 'make_order_link', { handle: ART });
  assert.equal(new URL(bare.structuredContent.url).searchParams.get('variant'), null);
});

test('a store outage becomes a readable tool error', async () => {
  const handler = createMcpHandler({ catalog, fetch: async () => { throw new Error('network down'); }, randomHex: () => 'e'.repeat(32) });
  const result = await call(handler, 'get_product_options', { handle: CANVAS });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /could not be reached/);
});

test('storeLink keeps links on the store', () => {
  assert.equal(new URL(storeLink(catalog, '/products/x')).origin, catalog.storeUrl);
});
