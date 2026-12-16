// Lambda entry point (handler `index.handler`, Node.js 22, ESM). No npm dependencies: the zip holds
// index.mjs, mcp.mjs, tools.mjs and catalog.json.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createMcpHandler } from './mcp.mjs';

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
if (process.env.STORE_URL) catalog.storeUrl = process.env.STORE_URL.replace(/\/+$/, '');

// One JSON line per event, no request bodies: tool arguments are never logged.
const log = (event, fields = {}) => console.log(JSON.stringify({ event, ...fields }));

export const handler = createMcpHandler({
  catalog,
  randomHex: () => randomBytes(16).toString('hex'),
  log,
  openaiChallenge: process.env.OPENAI_APPS_CHALLENGE || ''
});
