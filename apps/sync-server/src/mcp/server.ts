import { Value } from '@sinclair/typebox/value';
import type { TSchema } from '@sinclair/typebox';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: TSchema;
  // Args are validated against `inputSchema` before being passed in; handlers
  // can therefore narrow without re-validating.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (args: any) => Promise<unknown> | unknown;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcError {
  jsonrpc: '2.0';
  id: string | number | null;
  error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SERVER_NAME = 'zyke-sync';

const ERR_PARSE = -32700;
const ERR_INVALID_REQUEST = -32600;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_INTERNAL = -32603;

function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcError {
  const err: JsonRpcError['error'] = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id, error: err };
}

function successResponse(id: string | number | null, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

export interface McpServer {
  handle(req: unknown): Promise<JsonRpcResponse>;
  listToolNames(): string[];
}

export function createMcpServer(tools: ToolDefinition[]): McpServer {
  const toolMap = new Map(tools.map((t) => [t.name, t]));

  async function dispatch(req: JsonRpcRequest): Promise<JsonRpcResponse> {
    const id = req.id ?? null;
    switch (req.method) {
      case 'initialize':
        return successResponse(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: '1.0.0' },
        });
      case 'notifications/initialized':
      case 'ping':
        return successResponse(id, {});
      case 'tools/list':
        return successResponse(id, {
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });
      case 'tools/call': {
        const params = req.params as { name?: string; arguments?: unknown } | undefined;
        if (!params || typeof params.name !== 'string') {
          return errorResponse(id, ERR_INVALID_PARAMS, 'missing tool name');
        }
        const tool = toolMap.get(params.name);
        if (!tool) return errorResponse(id, ERR_METHOD_NOT_FOUND, `unknown tool: ${params.name}`);
        const args = params.arguments ?? {};
        if (!Value.Check(tool.inputSchema, args)) {
          const first = [...Value.Errors(tool.inputSchema, args)][0];
          const detail = first ? `${first.path} ${first.message}`.trim() : 'invalid arguments';
          return errorResponse(id, ERR_INVALID_PARAMS, detail);
        }
        try {
          const result = await tool.handler(args);
          return successResponse(id, {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
            isError: false,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return successResponse(id, {
            content: [{ type: 'text', text: `tool error: ${message}` }],
            isError: true,
          });
        }
      }
      default:
        return errorResponse(id, ERR_METHOD_NOT_FOUND, `unknown method: ${req.method}`);
    }
  }

  return {
    listToolNames: () => tools.map((t) => t.name),
    async handle(raw: unknown): Promise<JsonRpcResponse> {
      if (!raw || typeof raw !== 'object') {
        return errorResponse(null, ERR_PARSE, 'request must be a JSON object');
      }
      const req = raw as JsonRpcRequest;
      if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
        return errorResponse(req.id ?? null, ERR_INVALID_REQUEST, 'malformed JSON-RPC request');
      }
      try {
        return await dispatch(req);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorResponse(req.id ?? null, ERR_INTERNAL, message);
      }
    },
  };
}
