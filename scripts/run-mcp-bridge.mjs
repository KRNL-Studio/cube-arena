#!/usr/bin/env node
// The /run/mcp server for the operator's own agents, over stdio: adds the
// operator token from the env file, so no client's settings have to hold it.
//
//   node --env-file=.env.local scripts/run-mcp-bridge.mjs

import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const token = process.env.CUBE_OPERATOR_TOKEN;
if (!token) {
  console.error('CUBE_OPERATOR_TOKEN is not set.');
  process.exit(2);
}
const site = new StreamableHTTPClientTransport(new URL(`${process.env.CUBE_ARENA_SITE ?? 'https://cube.krnl.studio'}/run/mcp`), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const agent = new StdioServerTransport();
agent.onmessage = (m) =>
  site.send(m).catch((e) => {
    if (m.id !== undefined) return agent.send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `Cube Arena could not be reached: ${e.message}` } });
  });
site.onmessage = (m) => agent.send(m);
agent.onclose = () => process.exit(0);
await site.start();
await agent.start();
