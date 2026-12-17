import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { callTool, marketCountries } from '../src/tools.mjs';

// Australia, the US and Canada: each Shopify market has its own storefront address and currency.
// Runs without network: the storefronts are a stubbed fetch that answers in the market's currency.

const base = JSON.parse(readFileSync(new URL('../src/catalog.json', import.meta.url), 'utf8'));
const markets = JSON.parse(readFileSync(new URL('../src/markets.json', import.meta.url), 'utf8'));
const catalog = { ...base, markets };
const CANVAS = 'your-photo-on-canvas';
const ROLLED = 'your-photo-as-a-rolled-print';
const ART = base.editions[0].artworks[0].handle;

const PRICES = { 'bytevisions-store.com.au': 10000, 'store.bytevisions.com': 6900, 'ca.bytevisions.com': 9400 };
function storefronts() {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = new URL(url);
    calls.push(target);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        title: 'Your Photo on Canvas',
        options: [{ name: 'Size' }],
        variants: [{ id: 111, title: '16 × 12 in', options: ['16 × 12 in'], price: PRICES[target.host], available: true }]
      })
    };
  };
  return { fetchImpl, calls };
}
const run = (name, args, fetchImpl = storefronts().fetchImpl) => callTool(name, args, { catalog, fetch: fetchImpl, source: 'chatgpt' });

test('markets.json names the three markets, each on its own https storefront', () => {
  assert.deepEqual(marketCountries(catalog).sort(), ['AU', 'CA', 'US']);
  assert.equal(markets.markets[markets.defaultCountry].storeUrl, base.storeUrl);
  for (const market of Object.values(markets.markets)) {
    assert.match(market.storeUrl, /^https:\/\/[a-z0-9.-]+$/);
    assert.match(market.currency, /^[A-Z]{3}$/);
    assert.ok(market.photoKinds.includes('canvas'));
  }
  assert.equal(marketCountries(base).length, 1, 'a catalog without markets is Australia alone');
});

test('get_product_options reads prices from the shopper\'s storefront, in its currency', async () => {
  for (const [country, host, text] of [
    ['US', 'store.bytevisions.com', /USD 69\.00/],
    ['CA', 'ca.bytevisions.com', /CAD 94\.00/],
    ['AU', 'bytevisions-store.com.au', /AUD 100\.00/]
  ]) {
    const { fetchImpl, calls } = storefronts();
    const result = await run('get_product_options', { handle: CANVAS, country }, fetchImpl);
    assert.equal(calls[0].host, host);
    assert.match(result.content[0].text, text);
    assert.equal(result.structuredContent.country, country);
    assert.equal(result.structuredContent.deliveryIncludedIn, country);
    assert.equal(new URL(result.structuredContent.url).host, host);
    assert.equal(new URL(result.structuredContent.variants[0].url).host, host);
  }
});

test('the delivery line names the shopper\'s country, not Australia', async () => {
  const us = await run('get_product_options', { handle: CANVAS, country: 'US' });
  assert.match(us.content[0].text, /including delivery within the United States/);
  assert.doesNotMatch(us.content[0].text, /Australia/);
});

test('no country means Australia', async () => {
  const { fetchImpl, calls } = storefronts();
  const result = await run('get_product_options', { handle: CANVAS }, fetchImpl);
  assert.equal(calls[0].host, 'bytevisions-store.com.au');
  assert.equal(result.structuredContent.currency, 'AUD');
});

test('rolled prints are offered in Australia only', async () => {
  const fitUs = await run('check_photo_fit', { width_px: 4032, height_px: 3024, country: 'US' });
  assert.ok(!fitUs.structuredContent.products.some((product) => product.kind === 'rolled-print'));
  assert.ok(fitUs.structuredContent.products.every((product) => new URL(product.url).host === 'store.bytevisions.com'));
  const fitAu = await run('check_photo_fit', { width_px: 4032, height_px: 3024 });
  assert.ok(fitAu.structuredContent.products.some((product) => product.kind === 'rolled-print'));

  const { fetchImpl, calls } = storefronts();
  const refused = await run('get_product_options', { handle: ROLLED, country: 'CA' }, fetchImpl);
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /isn't sold in Canada/);
  assert.equal(calls.length, 0, 'refused before any fetch');
  const kind = await run('check_photo_fit', { width_px: 4032, height_px: 3024, product: 'rolled-print', country: 'US' });
  assert.equal(kind.isError, true);
});

test('browse_wall_art finds the coast pieces for a US shopper asking for ocean art', async () => {
  const result = await run('browse_wall_art', { country: 'US', query: 'ocean' });
  assert.equal(result.structuredContent.pieces.length, 6);
  assert.ok(result.structuredContent.pieces.every((piece) => new URL(piece.url).host === 'store.bytevisions.com'));
});

test('browse_wall_art and make_order_link link to the shopper\'s storefront', async () => {
  const browse = await run('browse_wall_art', { country: 'CA' });
  assert.ok(browse.structuredContent.pieces.every((piece) => new URL(piece.url).host === 'ca.bytevisions.com'));
  assert.ok(!browse.structuredContent.ownPhotoProducts.some((product) => product.handle === ROLLED));
  const link = await run('make_order_link', { handle: ART, country: 'US' });
  const url = new URL(link.structuredContent.url);
  assert.equal(url.host, 'store.bytevisions.com');
  assert.equal(url.pathname, `/products/${ART}`);
  assert.equal(url.searchParams.get('utm_source'), 'chatgpt');
});

test('a country the store doesn\'t sell to is a readable error', async () => {
  const result = await run('browse_wall_art', { country: 'GB' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /sells to Australia, the United States and Canada only/);
  const lower = await run('browse_wall_art', { country: 'us' });
  assert.equal(lower.structuredContent.country, 'US');
});
