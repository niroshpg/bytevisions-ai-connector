import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TOOL_DEFINITIONS } from '../src/tools.mjs';

// The Claude plugin in plugin/, checked against the directory's pre-submission rules that a test can see.
const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const read = (file) => readFileSync(path.join(PLUGIN, file), 'utf8');

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? [full, ...walk(full)] : [full];
  });
}

test('manifest has a valid, distinctive name and the fields the directory reads', () => {
  const manifest = JSON.parse(read('.claude-plugin/plugin.json'));
  assert.match(manifest.name, /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
  for (const field of ['description', 'version', 'license']) assert.ok(manifest[field], field);
  assert.ok(manifest.author?.name);
});

test('README has at least 40 words outside code blocks, and a licence file exists', () => {
  const prose = read('README.md').replace(/```[\s\S]*?```/g, '');
  assert.ok(prose.split(/\s+/).filter(Boolean).length >= 40);
  assert.ok(existsSync(path.join(PLUGIN, 'LICENSE')));
});

test('.mcp.json declares one remote http server with an https url or none yet', () => {
  const { mcpServers } = JSON.parse(read('.mcp.json'));
  const server = mcpServers.bytevisions;
  assert.equal(server.type, 'http');
  assert.ok(server.url === '' || /^https:\/\//.test(server.url), server.url);
  assert.equal(server.headers, undefined, 'no credentials in the plugin');
});

test('skill front matter parses and names every connector tool it relies on', () => {
  const skill = read('skills/photo-wall-art/SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, 'front matter');
  assert.match(front[1], /^name: photo-wall-art$/m);
  assert.match(front[1], /^description: .{40,}$/m);
  for (const tool of TOOL_DEFINITIONS) assert.ok(skill.includes(tool.name), tool.name);
});

test('plugin folder holds only small text files and no system files', () => {
  for (const file of walk(PLUGIN)) {
    const name = path.basename(file);
    assert.ok(!['.DS_Store', 'Thumbs.db', 'desktop.ini', '__MACOSX'].includes(name), file);
    assert.match(name, /^[A-Za-z0-9._-]+$/, file);
    if (statSync(file).isFile()) assert.ok(statSync(file).size < 256 * 1024, file);
  }
  assert.ok(!existsSync(path.join(PLUGIN, 'bin')), 'a top-level bin/ stops claude.ai installing the plugin');
});
