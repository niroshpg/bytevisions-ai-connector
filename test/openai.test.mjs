import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { OPENAI_CHALLENGE_PATH, createMcpHandler } from '../src/mcp.mjs';
import { TOOL_DEFINITIONS } from '../src/tools.mjs';

// The ChatGPT plugin in openai/ (Agent Plugins format) and the domain check route OpenAI's review needs.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENAI = path.join(ROOT, 'openai');
const readJson = (file) => JSON.parse(readFileSync(path.join(OPENAI, file), 'utf8'));
const plugin = readJson('plugin.json');
const openai = plugin.extensions['com.openai'];
const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((tool) => tool.name));

test('plugin.json has the root fields and matches the Claude plugin name and version', () => {
  for (const field of ['$schema', 'name', 'version', 'description', 'license', 'homepage', 'repository']) assert.ok(plugin[field], field);
  assert.ok(plugin.author?.name);
  const claude = JSON.parse(readFileSync(path.join(ROOT, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(plugin.name, claude.name);
  assert.equal(plugin.version, claude.version);
});

test('listing text fits the limits and advertises no prices or offers', () => {
  const ui = openai.interface;
  assert.ok(ui.displayName.length <= 30, 'displayName');
  assert.ok(ui.shortDescription.length <= 30, 'shortDescription');
  assert.ok(ui.longDescription.length <= 4000, 'longDescription');
  assert.ok(Array.isArray(ui.defaultPrompt) && ui.defaultPrompt.length >= 1 && ui.defaultPrompt.length <= 3);
  const listing = [plugin.description, ui.shortDescription, ui.longDescription, ...ui.capabilities].join(' ');
  assert.doesNotMatch(listing, /\$|\bAUD\b|price|discount|sale\b|free (delivery|shipping)|delivery included|% off/i);
});

test('every listing URL is https and every image it names exists', () => {
  const ui = openai.interface;
  for (const key of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) assert.match(ui[key], /^https:\/\//, key);
  for (const key of ['composerIcon', 'logo']) {
    assert.match(ui[key], /^\.\//, key);
    const file = path.join(OPENAI, ui[key]);
    assert.ok(existsSync(file), file);
    const png = readFileSync(file);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    assert.equal(width, height, 'square');
    assert.ok(width >= 48 && width <= 4096, `${width}px`);
    assert.ok(png.length <= 5 * 1024 * 1024);
  }
});

test('review has 5 positive and 3 negative test cases naming real tools', () => {
  const { positive, negative } = openai.review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  for (const item of positive) {
    for (const field of ['description', 'prompt', 'tools_triggered', 'expected_behavior']) assert.ok(item[field], field);
    for (const name of item.tools_triggered.split(',').map((s) => s.trim())) assert.ok(TOOL_NAMES.has(name), name);
  }
  for (const item of negative) for (const field of ['description', 'prompt']) assert.ok(item[field], field);
  const used = new Set(positive.flatMap((item) => item.tools_triggered.split(',').map((s) => s.trim())));
  assert.deepEqual([...used].sort(), [...TOOL_NAMES].sort(), 'positive cases cover every tool');
});

test('commerce is declared and the demo link is https or still to come', () => {
  assert.equal(openai.review.commerce, true);
  assert.ok(openai.review.commerce_description);
  assert.ok(openai.review.demo_recording_url === '' || /^https:\/\//.test(openai.review.demo_recording_url));
  assert.ok(openai.publication.countries.length >= 1);
  assert.ok(openai.publication.release_notes);
});

test('mcp.json declares one remote server, no credentials, https url or none yet', () => {
  const server = readJson('mcp.json').mcpServers.bytevisions;
  assert.equal(server.type, 'streamable-http');
  assert.ok(server.url === '' || /^https:\/\//.test(server.url), server.url);
  assert.equal(server.headers, undefined);
  assert.equal(server.extensions['com.openai'].auth.type, 'none');
});

const catalog = JSON.parse(readFileSync(path.join(ROOT, 'src', 'catalog.json'), 'utf8'));
const makeHandler = (openaiChallenge) => createMcpHandler({ catalog, randomHex: () => '0'.repeat(32), openaiChallenge });
const get = (handler, rawPath, method = 'GET') => handler({ rawPath, requestContext: { http: { method, path: rawPath } } });

test('the domain check path returns only the token as plain text', async () => {
  const handler = makeHandler('abc123-Token_x');
  const result = await get(handler, OPENAI_CHALLENGE_PATH);
  assert.equal(result.statusCode, 200);
  assert.match(result.headers['content-type'], /^text\/plain/);
  assert.equal(result.body, 'abc123-Token_x');
  const local = await handler({ requestContext: { http: { method: 'GET', path: `${OPENAI_CHALLENGE_PATH}?x=1` } } });
  assert.equal(local.body, 'abc123-Token_x', 'works behind the local server too');
});

test('with no token, or a malformed one, the path is a 404 and other GETs stay 405', async () => {
  for (const token of ['', 'has space', 'x'.repeat(600)]) {
    const result = await get(makeHandler(token), OPENAI_CHALLENGE_PATH);
    assert.equal(result.statusCode, 404, JSON.stringify(token));
    assert.ok(!result.body.includes('has space'));
  }
  const other = await get(makeHandler('abc'), '/mcp');
  assert.equal(other.statusCode, 405);
  const post = await makeHandler('abc')({ rawPath: OPENAI_CHALLENGE_PATH, requestContext: { http: { method: 'POST' } }, body: '{}' });
  assert.notEqual(post.body, 'abc', 'the token is only served to GET');
});

test('template and deploy.sh pass the token without committing one', () => {
  const template = readFileSync(path.join(ROOT, 'template.yaml'), 'utf8');
  assert.match(template, /OpenAiChallengeToken:\n\s+Type: String\n\s+Default: ''/);
  assert.match(template, /OPENAI_APPS_CHALLENGE: !Ref OpenAiChallengeToken/);
  const deploy = readFileSync(path.join(ROOT, 'deploy.sh'), 'utf8');
  assert.match(deploy, /--openai-challenge\)/);
  assert.match(deploy, /\[ -n "\$OPENAI_CHALLENGE" \] && PARAMS\+=/);
  assert.match(deploy, /openai\/mcp\.json/);
});
