// Runs the connector on your own computer for trying it out: `npm start`.
// It wraps the same Lambda handler in a plain Node HTTP server, so what you test is what gets deployed.
// Listens on 127.0.0.1 only. Endpoint: http://localhost:8787/mcp (PORT changes the port).
import { createServer } from 'node:http';
import { handler } from './src/index.mjs';

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const MAX_BYTES = 128 * 1024;

const server = createServer((req, res) => {
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BYTES) req.destroy();
    else chunks.push(chunk);
  });
  req.on('end', async () => {
    try {
      const result = await handler({
        requestContext: { http: { method: req.method, path: req.url } },
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
        isBase64Encoded: false
      });
      res.writeHead(result.statusCode, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, accept, mcp-session-id, mcp-protocol-version',
        'access-control-expose-headers': 'mcp-session-id',
        ...result.headers
      });
      res.end(result.body || '');
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
});

server.listen(port, host, () => {
  console.error(`Byte Visions connector running at http://localhost:${port}/mcp (Ctrl+C to stop)`);
});
