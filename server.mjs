// Runs the simulated plant, serves the operator page, the plant's state for its live overview at /api/state,
// and the assistant's tools as an MCP server at /api/mcp. The MCP server answers statelessly over Streamable
// HTTP, one server and transport per request, while the plant itself lives as long as the process.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { allowedHosts, refusalOf } from './guard.mjs';
import { plantWithHistory } from './plant.mjs';
import { callPlantTool, PLANT_TOOLS } from './tools.mjs';

const PORT = Number(process.env.PORT ?? 7110);
// Listen on this computer only, unless HOST says otherwise. ALLOWED_HOSTS adds names the server answers for,
// such as the address of a tunnel or a proxy in front of it, separated by commas.
const LISTEN_HOST = process.env.HOST ?? '127.0.0.1';
const HOSTS = allowedHosts(PORT, process.env.ALLOWED_HOSTS ?? '');

const plant = plantWithHistory({ seed: Number(process.env.SEED ?? 1) });
setInterval(() => plant.step(Date.now()), 1000);

function mcpServer() {
  const server = new Server({ name: 'plant-assistant', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: PLANT_TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const result = callPlantTool(plant, params.name, params.arguments ?? {});
    if ('error' in result) {
      return { isError: true, content: [{ type: 'text', text: result.error }] };
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  });
  return server;
}

async function handleMcp(request, response) {
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' }).end();
    return;
  }
  const server = mcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  response.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(request, response);
}

async function handleFile(response, name, type) {
  const body = await readFile(new URL(name, import.meta.url));
  response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
}

function handleState(response) {
  response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(plant.snapshot()));
}

createServer((request, response) => {
  const refusal = refusalOf(request.headers, HOSTS);
  if (refusal) {
    response.writeHead(refusal.status, { 'content-type': 'text/plain; charset=utf-8' }).end(refusal.reason);
    return;
  }
  const { pathname } = new URL(request.url ?? '/', 'http://localhost');
  const routes = {
    '/api/mcp': () => handleMcp(request, response),
    '/api/state': async () => handleState(response),
    '/app.js': () => handleFile(response, './app.js', 'text/javascript; charset=utf-8'),
  };
  const handled = (routes[pathname] ?? (() => handleFile(response, './index.html', 'text/html; charset=utf-8')))();
  handled.catch((error) => {
    console.error(error);
    if (!response.headersSent) {
      response.writeHead(500).end();
    }
  });
}).listen(PORT, LISTEN_HOST, () => console.log(`Plant assistant on http://localhost:${PORT}`));
