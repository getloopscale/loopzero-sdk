/**
 * Server notifications on `loopzero-sdk/mcp`: a real stdio child and a real Streamable HTTP server
 * (node:http, no fake transport) push notifications, and the connection hands them to the
 * application as typed events.
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError, NetworkError } from "../../src/errors.js";
import {
  connectMcpServer,
  type McpConnection,
  type McpServerNotification,
  mcpNotifications,
} from "../../src/mcp.js";

/**
 * Fake stdio server. CAPS (JSON) is its capabilities. On `resources/subscribe` it confirms, then
 * reports the resource updated; on `tools/call` it sends a log record, a malformed update and a
 * `ping` request, and when the ping is answered it logs the answer it got.
 */
const STDIO_SERVER = `
let buf = "";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) !== -1) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id === "ping-1") { send({ method: "notifications/message", params: { level: "info", data: { pong: m.result } } }); continue; }
    if (m.id === undefined) continue;
    const p = m.params || {};
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: "2025-06-18", capabilities: JSON.parse(process.env.CAPS) } });
    else if (m.method === "resources/subscribe") {
      send({ id: m.id, result: {} });
      send({ method: "notifications/resources/updated", params: { uri: p.uri } });
    } else if (m.method === "tools/call") {
      send({ method: "notifications/message", params: { level: "warning", logger: "db", data: "slow query" } });
      send({ method: "notifications/resources/updated", params: {} });
      send({ method: "notifications/tools/list_changed" });
      send({ id: "ping-1", method: "ping" });
      send({ id: m.id, result: { content: [{ type: "text", text: "ok" }] } });
    } else send({ id: m.id, result: {} });
  }
});
`;

const connectStdio = (caps: object) =>
  connectMcpServer("fake", {
    type: "stdio",
    command: "node",
    args: ["-e", STDIO_SERVER],
    env: { CAPS: JSON.stringify(caps) },
    requestTimeoutMs: 4000,
  });

describe("MCP notifications over stdio", () => {
  it("delivers a resource update after subscribeResource", async () => {
    const connection = await connectStdio({ resources: { subscribe: true } });
    const seen: McpServerNotification[] = [];
    try {
      await mcpNotifications(connection).watchNotifications((n) => {
        seen.push(n);
      });

      await mcpNotifications(connection).subscribeResource("file:///inbox");

      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]).toEqual({
        serverName: "fake",
        method: "notifications/resources/updated",
        kind: "resource_updated",
        uri: "file:///inbox",
      });
    } finally {
      await connection.close();
    }
  });

  it("types log records and list changes, and delivers a malformed update as other", async () => {
    const connection = await connectStdio({ tools: {} });
    const seen: McpServerNotification[] = [];
    try {
      await mcpNotifications(connection).watchNotifications((n) => {
        seen.push(n);
      });

      await connection.callTool("anything", {});

      await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(3));
      expect(seen.slice(0, 3)).toEqual([
        {
          serverName: "fake",
          method: "notifications/message",
          kind: "log_message",
          level: "warning",
          logger: "db",
          data: "slow query",
        },
        {
          serverName: "fake",
          method: "notifications/resources/updated",
          kind: "other",
          params: {},
        },
        {
          serverName: "fake",
          method: "notifications/tools/list_changed",
          kind: "tool_list_changed",
        },
      ]);
    } finally {
      await connection.close();
    }
  });

  it("answers a server ping with an empty result", async () => {
    const connection = await connectStdio({ tools: {} });
    const pongs: unknown[] = [];
    try {
      await mcpNotifications(connection).watchNotifications((n) => {
        if (n.kind === "log_message" && n.level === "info") pongs.push(n.data);
      });

      await connection.callTool("anything", {});

      await vi.waitFor(() => expect(pongs).toEqual([{ pong: {} }]));
    } finally {
      await connection.close();
    }
  });

  it("keeps delivering to other listeners when one throws", async () => {
    const connection = await connectStdio({ resources: { subscribe: true } });
    const seen: string[] = [];
    try {
      await mcpNotifications(connection).watchNotifications(() => {
        throw new Error("listener bug");
      });
      await mcpNotifications(connection).watchNotifications((n) => {
        seen.push(n.kind);
      });

      await mcpNotifications(connection).subscribeResource("file:///a");

      await vi.waitFor(() => expect(seen).toEqual(["resource_updated"]));
    } finally {
      await connection.close();
    }
  });

  it("stops delivering after the returned function is called", async () => {
    const connection = await connectStdio({ resources: { subscribe: true } });
    const seen: string[] = [];
    const witness: string[] = [];
    try {
      const stop = await mcpNotifications(connection).watchNotifications((n) => {
        seen.push(n.kind);
      });
      await mcpNotifications(connection).watchNotifications((n) => {
        witness.push(n.kind);
      });
      stop();

      await mcpNotifications(connection).subscribeResource("file:///a");

      await vi.waitFor(() => expect(witness).toEqual(["resource_updated"]));
      expect(seen).toEqual([]);
    } finally {
      await connection.close();
    }
  });

  it("refuses subscribeResource when the server does not advertise resources.subscribe", async () => {
    const connection = await connectStdio({ resources: {} });
    try {
      const error = await mcpNotifications(connection)
        .subscribeResource("file:///a")
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).code).toBe("mcp_capability_missing");
      expect((error as ConfigurationError).message).toContain("resources.subscribe");
    } finally {
      await connection.close();
    }
  });

  it("refuses setLogLevel when the server does not advertise logging", async () => {
    const connection = await connectStdio({ tools: {} });
    try {
      const error = await mcpNotifications(connection)
        .setLogLevel("debug")
        .catch((e: unknown) => e);

      expect((error as ConfigurationError).code).toBe("mcp_capability_missing");
      expect((error as ConfigurationError).message).toContain("logging");
    } finally {
      await connection.close();
    }
  });

  it("refuses a connection that connectMcpServer did not create", () => {
    const handMade: McpConnection = {
      protocolVersion: "2025-06-18",
      listTools: async () => [],
      callTool: async () => ({ content: [] }),
      listResources: async () => [],
      readResource: async () => [],
      listPrompts: async () => [],
      getPrompt: async () => ({ messages: [] }),
      close: async () => undefined,
    };

    const error = (() => {
      try {
        mcpNotifications(handMade);
        return undefined;
      } catch (e) {
        return e;
      }
    })();

    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).code).toBe("mcp_notifications_unavailable");
  });
});

interface HttpBehavior {
  /** Answer the GET with this status instead of opening a stream. */
  getStatus?: number;
  /** Close every open stream right after the first update, and refuse reopening with 500. */
  dropStreamAfterFirstPush?: boolean;
}

type RpcMessage = { id?: number; method: string; params?: { uri?: string } };

const sse = (message: object) => `data: ${JSON.stringify({ jsonrpc: "2.0", ...message })}\n\n`;

/** `tools/call` answers on an event stream that carries a progress notification before the reply. */
function answerToolCall(res: ServerResponse, id: number): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(
    sse({
      method: "notifications/progress",
      params: { progressToken: "t1", progress: 1, total: 2 },
    }),
  );
  res.end(sse({ id, result: { content: [] } }));
}

function answerJson(res: ServerResponse, m: RpcMessage & { id: number }): void {
  const result =
    m.method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: { resources: { subscribe: true } } }
      : {};
  res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
}

/** Opens a server-to-client stream, or refuses it as `behavior` says. */
function answerGet(res: ServerResponse, behavior: HttpBehavior, gets: number): boolean {
  const refusal =
    behavior.getStatus ??
    (behavior.dropStreamAfterFirstPush === true && gets > 1 ? 500 : undefined);
  if (refusal !== undefined) {
    res.writeHead(refusal).end();
    return false;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(": open\n\n");
  return true;
}

/** Pushes a resource update on every open stream, then drops them if `behavior` says so. */
function pushUpdate(streams: ServerResponse[], behavior: HttpBehavior, uri: string | undefined) {
  const update = sse({ method: "notifications/resources/updated", params: { uri } });
  for (const stream of streams) stream.write(update);
  if (behavior.dropStreamAfterFirstPush === true) for (const s of streams.splice(0)) s.end();
}

/** A Streamable HTTP server: POST JSON-RPC, GET opens the server-to-client stream. */
async function startHttpServer(
  behavior: HttpBehavior = {},
): Promise<{ server: Server; url: string }> {
  const streams: ServerResponse[] = [];
  let gets = 0;
  const handlePost = (res: ServerResponse, m: RpcMessage) => {
    if (m.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    if (m.method === "tools/call") {
      answerToolCall(res, m.id);
      return;
    }
    answerJson(res, { ...m, id: m.id });
    if (m.method === "resources/subscribe") pushUpdate(streams, behavior, m.params?.uri);
  };
  const server = createServer((req, res) => {
    if (req.method === "GET") {
      gets += 1;
      if (answerGet(res, behavior, gets)) streams.push(res);
      return;
    }
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => handlePost(res, JSON.parse(raw) as RpcMessage));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
}

describe("MCP notifications over Streamable HTTP", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0)) await fn();
  });

  async function connectHttp(behavior?: HttpBehavior) {
    const { server, url } = await startHttpServer(behavior);
    const connection = await connectMcpServer("remote", { url, requestTimeoutMs: 4000 });
    cleanup.push(async () => {
      await connection.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    });
    return { connection };
  }

  it("receives a resource update pushed on the server-to-client stream", async () => {
    const { connection } = await connectHttp();
    const seen: McpServerNotification[] = [];
    await mcpNotifications(connection).watchNotifications((n) => {
      seen.push(n);
    });

    await mcpNotifications(connection).subscribeResource("mail://inbox");

    await vi.waitFor(() =>
      expect(seen).toEqual([
        {
          serverName: "remote",
          method: "notifications/resources/updated",
          kind: "resource_updated",
          uri: "mail://inbox",
        },
      ]),
    );
  });

  it("delivers a notification the server sends inside a request's event stream", async () => {
    const { connection } = await connectHttp();
    const seen: McpServerNotification[] = [];
    await mcpNotifications(connection).watchNotifications((n) => {
      seen.push(n);
    });

    await connection.callTool("work", {});

    expect(seen).toEqual([
      {
        serverName: "remote",
        method: "notifications/progress",
        kind: "progress",
        progressToken: "t1",
        progress: 1,
        total: 2,
      },
    ]);
  });

  it("rejects watchNotifications with a typed error when the server answers 405", async () => {
    const { connection } = await connectHttp({ getStatus: 405 });

    const error = await mcpNotifications(connection)
      .watchNotifications(() => undefined)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).code).toBe("mcp_notification_stream_unsupported");
  });

  it("reports a stream that ends and cannot be reopened", async () => {
    const { connection } = await connectHttp({ dropStreamAfterFirstPush: true });
    const lost: NetworkError[] = [];
    await mcpNotifications(connection).watchNotifications(() => undefined, {
      onStreamLost: (error) => lost.push(error),
    });

    await mcpNotifications(connection).subscribeResource("mail://inbox");

    await vi.waitFor(
      () => expect(lost.map((e) => e.code)).toEqual(["mcp_notification_stream_lost"]),
      {
        timeout: 4000,
      },
    );
  });
});
