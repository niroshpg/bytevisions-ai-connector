// The connector's tools. Everything here is read-only: the tools read catalog.json (built from the
// repository configs), markets.json (the store's Shopify markets) and the storefront's public Ajax endpoints, and the most they return is a link to
// a product page. Nothing creates a cart, an order or a checkout, and no tool accepts a photo, a name
// or an address.

export const TIER_TEXT = Object.freeze({
  ready: 'Sharp at 300 dpi from the original pixels.',
  enhance: 'Prints well. Byte Visions enhances it to 300 dpi before printing.',
  soft: 'Can be ordered, but may look soft. Byte Visions checks it by eye before printing.',
  blocked: 'Too small for this size. The store will not offer it.'
});

const PRODUCT_KINDS = ['canvas', 'canvas-set', 'rolled-print'];
const HANDLE = /^[a-z0-9][a-z0-9-]{0,120}$/;

/** Same formula as evaluatePhotoQuality in scripts/lib/custom-canvas.mjs and the product page. */
export function evaluateFit({ width, height }, { printWidthPx, printHeightPx }, quality) {
  const scale = Math.max(printWidthPx / width, printHeightPx / height);
  const effectivePpi = Math.floor(quality.targetPpi / scale);
  const tier = scale <= 1 ? 'ready'
    : effectivePpi >= quality.enhancePpi ? 'enhance'
      : effectivePpi >= quality.minimumPpi ? 'soft'
        : 'blocked';
  return { tier, effectivePpi };
}

// --------------------------------------------------------------------------------------------------
// Markets. Each Shopify market has its own storefront address and currency (markets.json); prices read
// from that address come back in that currency. US and Canada sell canvases only, not rolled prints.
// A catalog without markets (the tests' bare catalog.json) is one Australian market.
// --------------------------------------------------------------------------------------------------

function marketTable(catalog) {
  return catalog.markets?.markets || { AU: { name: 'Australia', storeUrl: catalog.storeUrl, currency: catalog.currency, photoKinds: [...PRODUCT_KINDS] } };
}

export function marketCountries(catalog) {
  return Object.keys(marketTable(catalog));
}

function resolveMarket(catalog, args) {
  const table = marketTable(catalog);
  const fallback = catalog.markets?.defaultCountry || Object.keys(table)[0];
  const raw = optionalString(args, 'country', { max: 2 }).toUpperCase() || fallback;
  const market = table[raw];
  if (!market) {
    const names = Object.values(table).map((item) => item.name);
    throw new ToolInputError(`Byte Visions sells to ${names.join(', ').replace(/, ([^,]*)$/, ' and $1')} only. country must be one of ${Object.keys(table).join(', ')}.`);
  }
  return { country: raw, ...market };
}

function marketPhotoProducts(catalog, market) {
  return catalog.photoProducts.filter((product) => market.photoKinds.includes(product.kind));
}

/** UTM-tagged absolute URL on the store. `source` is the assistant (claude, chatgpt, grok, ...). */
export function storeLink(catalog, pathname, { source = 'ai-assistant', params = {} } = {}) {
  const url = new URL(pathname, catalog.storeUrl);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  url.searchParams.set('utm_source', source);
  url.searchParams.set('utm_medium', 'ai-connector');
  url.searchParams.set('utm_campaign', 'bytevisions-connector');
  return url.toString();
}

/** Markdown link, so chat apps show a clickable link rather than a bare address. */
function mdLink(label, url) {
  return `[${String(label).replace(/[[\]]/g, '')}](${url})`;
}

function money(cents, currency) {
  return `${currency} ${(Number(cents) / 100).toFixed(2)}`;
}

function textResult(text, structuredContent) {
  return { content: [{ type: 'text', text }], structuredContent };
}

function errorResult(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

class ToolInputError extends Error {}

function requireInteger(args, key, { min, max }) {
  const value = args?.[key];
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ToolInputError(`${key} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function optionalString(args, key, { max = 200 } = {}) {
  const value = args?.[key];
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > max) throw new ToolInputError(`${key} must be text of at most ${max} characters.`);
  return value.trim();
}

function allProductHandles(catalog, market) {
  return new Set([
    ...marketPhotoProducts(catalog, market).map((product) => product.handle),
    ...catalog.editions.flatMap((edition) => edition.artworks.map((artwork) => artwork.handle))
  ]);
}

function catalogTitle(catalog, handle) {
  const photo = catalog.photoProducts.find((product) => product.handle === handle);
  if (photo) return photo.title;
  for (const edition of catalog.editions) {
    const artwork = edition.artworks.find((item) => item.handle === handle);
    if (artwork) return artwork.title;
  }
  return 'Byte Visions product page';
}

function requireStoreHandle(catalog, args, market) {
  const handle = optionalString(args, 'handle', { max: 121 });
  if (HANDLE.test(handle) && !allProductHandles(catalog, market).has(handle) && allProductHandles(catalog, { photoKinds: PRODUCT_KINDS }).has(handle)) {
    throw new ToolInputError(`${catalogTitle(catalog, handle)} isn't sold in ${market.name}. Offer the canvas or the 3-panel canvas set instead.`);
  }
  if (!HANDLE.test(handle) || !allProductHandles(catalog, market).has(handle)) {
    throw new ToolInputError('handle must be one of the Byte Visions product handles returned by browse_wall_art or check_photo_fit.');
  }
  return handle;
}

/** GET /products/<handle>.js on the market's storefront. Prices are in cents of that market's currency. */
async function fetchProduct(market, handle, fetchImpl) {
  const response = await fetchImpl(new URL(`/products/${handle}.js`, market.storeUrl), {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error(`The store answered ${response.status} for ${handle}.`);
  const product = await response.json();
  if (!product || !Array.isArray(product.variants)) throw new Error(`The store returned no variants for ${handle}.`);
  return product;
}

function summariseVariants(product) {
  const names = Array.isArray(product.options) ? product.options.map((option) => (typeof option === 'string' ? option : option?.name)) : [];
  return product.variants.map((variant) => {
    const options = {};
    (variant.options || [variant.option1, variant.option2, variant.option3]).forEach((value, index) => {
      if (value !== null && value !== undefined) options[names[index] || `Option ${index + 1}`] = value;
    });
    return { id: variant.id, title: variant.title, options, priceCents: variant.price, available: variant.available !== false };
  });
}

// --------------------------------------------------------------------------------------------------
// Tool definitions (MCP tools/list). Every tool sets readOnlyHint, destructiveHint and openWorldHint
// explicitly, as ChatGPT's review asks: read-only, nothing destructive, and a bounded catalog (one store).
// --------------------------------------------------------------------------------------------------

const READ_ONLY = Object.freeze({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'check_photo_fit',
    title: 'Check which print sizes suit a photo',
    description: 'Given a photo\'s width and height in pixels, says which Byte Visions canvas and print sizes it will print well at, '
      + 'using the same check as the store\'s product page. Use it when someone wants their own photo or image printed as wall art. '
      + 'Only the pixel dimensions are needed; never send the photo itself. The result links each product page; pass the link on to the shopper.',
    inputSchema: {
      type: 'object',
      properties: {
        width_px: { type: 'integer', minimum: 1, maximum: 100000, description: 'Photo width in pixels, after rotation.' },
        height_px: { type: 'integer', minimum: 1, maximum: 100000, description: 'Photo height in pixels, after rotation.' },
        product: { type: 'string', enum: [...PRODUCT_KINDS, 'all'], default: 'all', description: 'canvas (single landscape canvas), canvas-set (three portrait panels side by side), rolled-print (paper, Australia only), or all.' },
        country: { type: 'string', enum: ['AU', 'US', 'CA'], description: 'Shopper\'s country: AU (Australia, default), US or CA. Sets the store address, currency and which products are offered.' }
      },
      required: ['width_px', 'height_px'],
      additionalProperties: false
    },
    annotations: READ_ONLY
  },
  {
    name: 'browse_wall_art',
    title: 'Browse Byte Visions wall art',
    description: 'Lists Byte Visions\' ready-made canvas wall art (Australian scenes, coastal scenes and abstract pieces), optionally filtered by words '
      + 'such as "beach", "night" or "abstract", with links to each piece. Use get_product_options for sizes and prices.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 100, description: 'A few words for the theme or subject, such as beach, night or abstract. Leave out to list everything.' },
        country: { type: 'string', enum: ['AU', 'US', 'CA'], description: 'Shopper\'s country: AU (Australia, default), US or CA. Sets the store address, currency and which products are offered.' }
      },
      additionalProperties: false
    },
    annotations: READ_ONLY
  },
  {
    name: 'get_product_options',
    title: 'Get sizes, finishes and prices',
    description: 'Returns the live sizes, finishes, prices and availability of one Byte Visions product, read from the store. '
      + 'Prices are in the shopper\'s currency (AUD, USD or CAD, set by country) and include delivery within that country. '
      + 'Each option comes with a link to the product page with it selected.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', maxLength: 121, description: 'Product handle from browse_wall_art or check_photo_fit.' },
        country: { type: 'string', enum: ['AU', 'US', 'CA'], description: 'Shopper\'s country: AU (Australia, default), US or CA. Sets the store address, currency and which products are offered.' }
      },
      required: ['handle'],
      additionalProperties: false
    },
    annotations: READ_ONLY
  },
  {
    name: 'make_order_link',
    title: 'Make a link to order',
    description: 'Returns a link to the Byte Visions product page with the chosen size and finish selected. The shopper reviews it, '
      + 'uploads their photo there for photo products, and pays on the store. This tool never places an order.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', maxLength: 121, description: 'Product handle.' },
        variant_id: { type: 'integer', minimum: 1, description: 'Variant id from get_product_options, called with the same country. Leave out to link the product page with no option chosen.' },
        country: { type: 'string', enum: ['AU', 'US', 'CA'], description: 'Shopper\'s country: AU (Australia, default), US or CA. Sets the store address, currency and which products are offered.' }
      },
      required: ['handle'],
      additionalProperties: false
    },
    annotations: READ_ONLY
  }
]);

// --------------------------------------------------------------------------------------------------
// Implementations
// --------------------------------------------------------------------------------------------------

function checkPhotoFit(catalog, args, context) {
  const width = requireInteger(args, 'width_px', { min: 1, max: 100000 });
  const height = requireInteger(args, 'height_px', { min: 1, max: 100000 });
  const kind = optionalString(args, 'product') || 'all';
  if (kind !== 'all' && !PRODUCT_KINDS.includes(kind)) throw new ToolInputError(`product must be one of ${[...PRODUCT_KINDS, 'all'].join(', ')}.`);
  const market = resolveMarket(catalog, args);
  if (kind !== 'all' && !market.photoKinds.includes(kind)) {
    throw new ToolInputError(`${kind} isn't sold in ${market.name}. Use one of: ${market.photoKinds.join(', ')}.`);
  }

  const shortEdgeOk = Math.min(width, height) >= catalog.quality.minimumSourceEdgePx;
  const products = marketPhotoProducts(catalog, market)
    .filter((product) => kind === 'all' || product.kind === kind)
    .map((product) => {
      const sizes = product.sizes.map((size) => {
        const fit = shortEdgeOk ? evaluateFit({ width, height }, size, catalog.quality) : { tier: 'blocked', effectivePpi: 0 };
        return { key: size.key, label: size.label, tier: fit.tier, effectivePpi: fit.effectivePpi, meaning: TIER_TEXT[fit.tier] };
      });
      const largest = (tiers) => [...sizes].reverse().find((size) => tiers.includes(size.tier))?.label || null;
      return {
        kind: product.kind,
        title: product.title,
        handle: product.handle,
        url: storeLink(market, `/products/${product.handle}`, { source: context.source }),
        largestSharpSize: largest(['ready']),
        largestGoodSize: largest(['ready', 'enhance']),
        sizes
      };
    });

  const lines = [`Photo ${width} × ${height} px.`];
  if (!shortEdgeOk) lines.push(`Its shorter side is under ${catalog.quality.minimumSourceEdgePx} px, so the store won't accept it for any size.`);
  if (height > width) lines.push('It is portrait. The single canvas and rolled prints are landscape and the panel set is wide, so the store crops it to fit; check the crop on the product page.');
  for (const product of products) {
    const good = product.largestGoodSize;
    const sharp = product.largestSharpSize && product.largestSharpSize !== good ? ` (sharp from the original pixels up to ${product.largestSharpSize})` : '';
    lines.push(good
      ? `- ${mdLink(product.title, product.url)}: prints well up to ${good}${sharp}.`
      : `- ${product.title}: no size prints well.`);
  }
  lines.push('The check counts pixels only. A blurred or heavily compressed photo can pass and still print soft.');
  if (products.some((product) => product.largestGoodSize)) {
    lines.push('Give the shopper the product link above for the size you suggest, so they can upload the photo and order. Call get_product_options for prices.');
  }
  return textResult(lines.join('\n'), { width, height, country: market.country, products });
}

// Everyday words a shopper uses, mapped to words that appear in the catalogue's titles, edition labels or
// collection handles. Keep each list to words that only fit that theme.
const SEARCH_SYNONYMS = Object.freeze({
  beach: ['coast'], ocean: ['coast'], sea: ['coast'], seaside: ['coast'], shore: ['coast', 'shoreline'],
  coastal: ['coast'], surf: ['coast'], wave: ['coast'], swim: ['coast', 'swim'],
  star: ['night', 'constellations'], starry: ['night', 'constellations'], moon: ['night', 'moon'],
  moonlight: ['night', 'moon'], moonlit: ['night', 'moon'], evening: ['night'],
  modern: ['abstract'], minimalist: ['abstract'], minimal: ['abstract'], geometric: ['abstract'],
  australian: ['australia'], landscape: ['australia', 'coast'], nature: ['australia', 'coast']
});

function searchTerms(word) {
  const stems = [word];
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) stems.push(word.slice(0, -1));
  if (word.length > 4 && word.endsWith('es')) stems.push(word.slice(0, -2));
  return [...new Set(stems.flatMap((stem) => [stem, ...(SEARCH_SYNONYMS[stem] ?? [])]))];
}

// Words of one or two letters are dropped, and a word matches the start of a word in a piece's title, edition or
// collection. Each query word counts only if it tells pieces apart: a word that matches every piece ("canvas", "art") or none
// ("bedroom") is skipped, so the rest of the query still finds something. Pieces matching more words come first.
function matchPieces(pieces, words) {
  if (!words.length) return pieces;
  const hits = pieces.map((piece) => ({ piece, matched: new Set() }));
  let anyMatched = false;
  for (const word of words) {
    const terms = searchTerms(word);
    const matching = hits.filter(({ piece }) => terms.some((term) => piece.haystack.some((token) => token.startsWith(term))));
    if (matching.length === 0) continue;
    anyMatched = true;
    if (matching.length === hits.length) continue;
    for (const hit of matching) hit.matched.add(word);
  }
  if (!anyMatched) return [];
  const ranked = hits.filter((hit) => hit.matched.size > 0).sort((a, b) => b.matched.size - a.matched.size);
  return ranked.length ? ranked.map((hit) => hit.piece) : pieces;
}

function browseWallArt(catalog, args, context) {
  const market = resolveMarket(catalog, args);
  const query = optionalString(args, 'query', { max: 100 }).toLowerCase();
  const words = query.split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const pieces = catalog.editions.flatMap((edition) => edition.artworks.map((artwork) => ({
    title: artwork.title,
    handle: artwork.handle,
    collection: edition.label,
    url: storeLink(market, `/products/${artwork.handle}`, { source: context.source }),
    haystack: [artwork.title, edition.label, edition.collectionHandle ?? '', artwork.handle]
      .join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  })));
  const matches = matchPieces(pieces, words).map(({ haystack, ...piece }) => piece);
  const photo = marketPhotoProducts(catalog, market).map((product) => ({
    title: product.title,
    handle: product.handle,
    url: storeLink(market, `/products/${product.handle}`, { source: context.source })
  }));
  const text = matches.length
    ? `${matches.length} piece${matches.length === 1 ? '' : 's'}:\n${matches.map((piece) => `- ${mdLink(piece.title, piece.url)} (${piece.collection})`).join('\n')}`
    : `No ready-made piece matches "${query}". Byte Visions can also print the shopper's own photo: ${photo.map((item) => mdLink(item.title, item.url)).join(', ')}.`;
  return textResult(text, { query, country: market.country, pieces: matches, ownPhotoProducts: photo });
}

async function getProductOptions(catalog, args, context) {
  const market = resolveMarket(catalog, args);
  const handle = requireStoreHandle(catalog, args, market);
  const product = await fetchProduct(market, handle, context.fetch);
  const variants = summariseVariants(product);
  const isPhotoProduct = catalog.photoProducts.some((item) => item.handle === handle);
  const url = storeLink(market, `/products/${handle}`, { source: context.source });
  const withLinks = variants.map((variant) => ({
    ...variant,
    url: storeLink(market, `/products/${handle}`, { source: context.source, params: { variant: variant.id } })
  }));
  const lines = [`${mdLink(product.title, url)}, prices in ${market.currency} including delivery within ${market.name}:`];
  for (const variant of withLinks) {
    lines.push(`- ${mdLink(variant.title, variant.url)}: ${money(variant.priceCents, market.currency)}${variant.available ? '' : ' (unavailable)'} [variant_id ${variant.id}]`);
  }
  lines.push('Each option links to the product page with that option selected.');
  if (isPhotoProduct) lines.push('The shopper uploads their photo on the product page, where the same size check runs again.');
  return textResult(lines.join('\n'), {
    handle,
    title: product.title,
    country: market.country,
    currency: market.currency,
    deliveryIncludedIn: market.country,
    isPhotoProduct,
    url,
    variants: withLinks
  });
}

async function makeOrderLink(catalog, args, context) {
  const market = resolveMarket(catalog, args);
  const handle = requireStoreHandle(catalog, args, market);
  const variantId = args?.variant_id;
  let variant = null;
  if (variantId !== undefined) {
    if (!Number.isInteger(variantId) || variantId < 1) throw new ToolInputError('variant_id must be a positive whole number.');
    const product = await fetchProduct(market, handle, context.fetch);
    variant = summariseVariants(product).find((item) => item.id === variantId);
    if (!variant) throw new ToolInputError(`variant_id ${variantId} is not a variant of ${handle}. Call get_product_options first.`);
  }
  const url = storeLink(market, `/products/${handle}`, { source: context.source, params: { variant: variant?.id } });
  const isPhotoProduct = catalog.photoProducts.some((item) => item.handle === handle);
  const text = [
    `Order link: ${mdLink(catalogTitle(catalog, handle), url)}`,
    variant ? `Selected: ${variant.title}, ${money(variant.priceCents, market.currency)}${variant.available ? '' : ' (currently unavailable)'}.` : 'No size or finish is selected yet.',
    isPhotoProduct ? 'The shopper uploads their photo on that page, then checks out on the store.' : 'The shopper checks out on the store.'
  ].join('\n');
  return textResult(text, { url, handle, country: market.country, variant, isPhotoProduct });
}

const IMPLEMENTATIONS = {
  check_photo_fit: checkPhotoFit,
  browse_wall_art: browseWallArt,
  get_product_options: getProductOptions,
  make_order_link: makeOrderLink
};

/** Runs a tool. Input problems and store errors come back as tool errors the assistant can read. */
export async function callTool(name, args, { catalog, fetch: fetchImpl = globalThis.fetch, source = 'ai-assistant', log = () => {} } = {}) {
  const implementation = IMPLEMENTATIONS[name];
  if (!implementation) return null;
  try {
    return await implementation(catalog, args || {}, { fetch: fetchImpl, source });
  } catch (error) {
    if (error instanceof ToolInputError) return errorResult(error.message);
    log('tool_failed', { tool: name, message: error?.message });
    return errorResult('The Byte Visions store could not be reached just now. Try again shortly, or visit the store directly.');
  }
}
