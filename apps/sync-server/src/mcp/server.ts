import { Value } from '@sinclair/typebox/value';
import type { TSchema } from '@sinclair/typebox';
import { isMcpRead, mcpToolVisible, renderSharingInstructions } from '@zykeco/data-api';
import {
  hasUserPreferences,
  renderPreferenceInstructions,
  withoutHiddenScores,
  type GroupAccess,
  type SharingManifest,
} from '@zykeco/sync-protocol';

import type { PreferencesResolver } from './preferences.js';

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

export interface McpServerOptions {
  /**
   * Supplies the user's display preferences. Optional so a server can be built
   * without a database (tests, and any embedder that only wants the dispatch
   * loop); when omitted, responses look exactly as they did before preferences
   * existed.
   */
  preferences?: PreferencesResolver;
  /**
   * The connection's data sharing: the stored manifest and its effective
   * access (manifest intersected with the token's scopes). `tools/list` leaves
   * out the tools it cannot read any group of, and `initialize` says what it
   * cannot read. Absent: everything (tests, embedders).
   */
  sharing?: { manifest: SharingManifest; access: GroupAccess };
}

export function createMcpServer(
  tools: ToolDefinition[],
  options: McpServerOptions = {},
): McpServer {
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const { preferences, sharing } = options;
  const listed = sharing ? tools.filter((t) => mcpToolVisible(t.name, sharing.access)) : tools;

  async function dispatch(req: JsonRpcRequest): Promise<JsonRpcResponse> {
    const id = req.id ?? null;
    switch (req.method) {
      case 'initialize': {
        // `instructions` is delivered once and hosts cache it for the life of
        // the connection, so a preference changed mid-session never reaches an
        // already-connected client through here. That is why the per-call block
        // below is the load-bearing mechanism and this is belt-and-braces —
        // don't "optimize away" the per-call block on the strength of this one.
        const prefs = await preferences?.load();
        const instructions = [
          prefs ? renderPreferenceInstructions(prefs) : '',
          sharing ? (renderSharingInstructions(sharing.manifest, sharing.access) ?? '') : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        return successResponse(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: '1.0.0' },
          ...(instructions ? { instructions } : {}),
        });
      }
      case 'notifications/initialized':
      case 'ping':
        return successResponse(id, {});
      case 'tools/list':
        return successResponse(id, {
          tools: listed.map((t) => ({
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
          // Preferences are read per call, not per server: this instance is
          // built once in `mcpRoutes()` and outlives every request, so anything
          // cached here would be pinned to whatever was true at boot.
          //
          // A read-layer tool answers with the preferences its own read
          // transaction saw, the same ones its SQL withheld a hidden score
          // under. Those drive the filter, the guidance and `userPreferences`;
          // a second read here could see a profile written in between and
          // leave the rows under one score mode and the guidance under
          // another. Any other handler falls back to a read of its own.
          //
          // The preferences always resolve (an unsynced or legacy profile comes
          // back as all-nulls), so gate on `hasUserPreferences` rather than on
          // their being present. Attaching an all-null object would tell a
          // client "preferences: none of them" instead of staying silent.
          const output = await tool.handler(args);
          const read = isMcpRead(output) ? output : null;
          const raw = read ? read.result : output;
          const loaded = preferences && (read ? read.preferences : await preferences.load());
          const prefs = loaded && hasUserPreferences(loaded) ? loaded : null;
          const result = prefs ? withoutHiddenScores(raw, prefs) : raw;
          const guidance = prefs ? renderPreferenceInstructions(prefs) : '';

          // The two surfaces deliberately diverge from here on: `content[0]`
          // is the tool result alone, `structuredContent` is that result plus
          // `userPreferences`. They used to be identical — `content[0].text`
          // was exactly `JSON.stringify(structuredContent)` — so folding the
          // block into `result` would serialize it into both and bill the
          // client for it twice. Splitting it means a host reading either
          // surface gets the preferences exactly once. (No tool declares an
          // `outputSchema`, so a host is free to ignore `structuredContent`
          // entirely, which is why the prose has to be in `content` at all.)
          return successResponse(id, {
            content: [
              { type: 'text', text: JSON.stringify(result) },
              ...(guidance ? [{ type: 'text', text: guidance }] : []),
            ],
            structuredContent:
              prefs && result && typeof result === 'object' && !Array.isArray(result)
                ? { ...result, userPreferences: prefs }
                : result,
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
    listToolNames: () => listed.map((t) => t.name),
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
