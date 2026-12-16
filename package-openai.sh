#!/usr/bin/env bash
# Builds the ChatGPT plugin ZIP for upload in the OpenAI Platform dashboard: dist/bytevisions-wall-art-openai.zip,
# with plugin.json and mcp.json at the ZIP root. Needs the endpoint in openai/mcp.json, which deploy.sh writes.
# Reads and zips local files only; it uploads nothing.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/openai"
command -v zip >/dev/null || { echo "zip is required" >&2; exit 1; }

node - "$SRC" <<'NODE'
const fs = require('fs');
const path = require('path');
const dir = process.argv[2];
const plugin = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
const mcp = JSON.parse(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8'));
const url = mcp.mcpServers?.bytevisions?.url || '';
if (!/^https:\/\//.test(url)) {
  console.error('openai/mcp.json has no https endpoint yet. Run ./deploy.sh --apply first, then commit openai/mcp.json.');
  process.exit(1);
}
const review = plugin.extensions['com.openai'].review;
if (!review.demo_recording_url) console.warn('Note: review.demo_recording_url is empty. Add the walkthrough video link here or in the dashboard.');
NODE

mkdir -p "$HERE/dist"
OUT="$HERE/dist/bytevisions-wall-art-openai.zip"
rm -f "$OUT"
(cd "$SRC" && zip -q -X -r "$OUT" plugin.json mcp.json LICENSE assets)
echo "Built $OUT"
