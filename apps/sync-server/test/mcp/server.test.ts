import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { Type } from '@sinclair/typebox';

import {
  createMcpServer,
  MCP_PROTOCOL_VERSION,
  type JsonRpcResponse,
  type ToolDefinition,
} from '../../src/mcp/server.js';

function isError(res: JsonRpcResponse): res is Extract<JsonRpcResponse, { error: unknown }> {
  return 'error' in res;
}
function isSuccess(res: JsonRpcResponse): res is Extract<JsonRpcResponse, { result: unknown }> {
  return 'result' in res;
}

const tools: ToolDefinition[] = [
  {
    name: 'echo',
    description: 'echo back the message arg',
    inputSchema: Type.Object(
      { message: Type.String({ minLength: 1 }) },
      { additionalProperties: false },
    ),
    handler: (args: { message: string }) => ({ echoed: args.message }),
  },
  {
    name: 'boom',
    description: 'always throws',
    inputSchema: Type.Object({}, { additionalProperties: false }),
    handler: () => {
      throw new Error('boom');
    },
  },
];

describe('createMcpServer', () => {
  let server: ReturnType<typeof createMcpServer>;
  before(() => {
    server = createMcpServer(tools);
  });
  after(() => {
    /* no-op */
  });

  it('handles initialize', async () => {
    const res = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert.ok(isSuccess(res));
    const result = res.result as { protocolVersion: string; serverInfo: { name: string } };
    assert.equal(result.protocolVersion, MCP_PROTOCOL_VERSION);
    assert.equal(result.serverInfo.name, 'zyke-sync');
  });

  it('handles ping', async () => {
    const res = await server.handle({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.ok(isSuccess(res));
  });

  it('lists tools', async () => {
    const res = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.ok(isSuccess(res));
    const { tools: listed } = res.result as { tools: { name: string }[] };
    assert.deepEqual(listed.map((t) => t.name).sort(), ['boom', 'echo']);
  });

  it('calls a tool', async () => {
    const res = await server.handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'echo', arguments: { message: 'hi' } },
    });
    assert.ok(isSuccess(res));
    const result = res.result as {
      content: { type: string; text: string }[];
      structuredContent: unknown;
      isError: boolean;
    };
    assert.equal(result.isError, false);
    assert.deepEqual(result.structuredContent, { echoed: 'hi' });
    assert.equal(result.content[0]!.text, JSON.stringify({ echoed: 'hi' }));
  });

  it('rejects unknown tool', async () => {
    const res = await server.handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'nope', arguments: {} },
    });
    assert.ok(isError(res));
    assert.equal(res.error.code, -32601);
  });

  it('rejects invalid tool args', async () => {
    const res = await server.handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'echo', arguments: { message: '' } },
    });
    assert.ok(isError(res));
    assert.equal(res.error.code, -32602);
  });

  it('handler errors come back as isError content (not JSON-RPC error)', async () => {
    const res = await server.handle({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'boom', arguments: {} },
    });
    assert.ok(isSuccess(res));
    const result = res.result as { isError: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /boom/);
  });

  it('rejects malformed JSON-RPC envelope', async () => {
    const res = await server.handle({ method: 'tools/list' });
    assert.ok(isError(res));
    assert.equal(res.error.code, -32600);
  });

  it('rejects unknown method', async () => {
    const res = await server.handle({ jsonrpc: '2.0', id: 8, method: 'unknown/method' });
    assert.ok(isError(res));
    assert.equal(res.error.code, -32601);
  });

  it('rejects non-object body', async () => {
    const res = await server.handle('not an object');
    assert.ok(isError(res));
    assert.equal(res.error.code, -32700);
  });
});
