/**
 * `routeMcpNotificationsToAgent`: MCP notifications as an external trigger for agent turns.
 *
 * The source is a stand-in for a connection (it declares the published `McpNotificationSource`
 * type, so a drift in that interface fails `tsc`), and the agent is a stand-in that declares the
 * published `AgentLike`. The end-to-end path from a real server is covered by
 * `notifications.test.ts`; here the subject is which notifications become turns and in what order.
 */
import { describe, expect, it, vi } from "vitest";
import { NetworkError } from "../../src/errors.js";
import {
  describeMcpNotification,
  type McpNotificationSource,
  type McpServerNotification,
  routeMcpNotificationsToAgent,
} from "../../src/mcp.js";
import type { AgentLike, RunLike } from "../../src/types/agent-like.js";
import type { RunResult } from "../../src/types/run.js";

function fakeSource(): {
  source: McpNotificationSource;
  emit: (n: McpServerNotification) => void;
  loseStream: (error: NetworkError) => void;
  stopped: () => boolean;
} {
  let listener: ((n: McpServerNotification) => void | Promise<void>) | undefined;
  let onLost: ((error: NetworkError) => void) | undefined;
  let stopped = false;
  const source: McpNotificationSource = {
    watchNotifications: (l, options) => {
      listener = l;
      onLost = options?.onStreamLost;
      return Promise.resolve(() => {
        stopped = true;
      });
    },
  };
  return {
    source,
    emit: (n) => {
      if (!stopped) void listener?.(n);
    },
    loseStream: (error) => onLost?.(error),
    stopped: () => stopped,
  };
}

/** An agent whose turns finish only when the test releases them, to observe ordering. */
function gatedAgent(): { agent: AgentLike; messages: string[]; release: () => void } {
  const messages: string[] = [];
  const gates: Array<() => void> = [];
  const agent: AgentLike = {
    agentId: "routed-agent",
    send: (message) => {
      messages.push(typeof message === "string" ? message : message.text);
      const run: RunLike = {
        status: "running",
        stream: async function* () {},
        wait: () =>
          new Promise<RunResult>((resolve) => {
            gates.push(() => resolve({ status: "finished" } as RunResult));
          }),
        cancel: () => Promise.resolve(),
      };
      return Promise.resolve(run);
    },
  };
  return { agent, messages, release: () => gates.shift()?.() };
}

const updated = (uri: string): McpServerNotification => ({
  serverName: "inbox",
  method: "notifications/resources/updated",
  kind: "resource_updated",
  uri,
});

const log: McpServerNotification = {
  serverName: "inbox",
  method: "notifications/message",
  kind: "log_message",
  level: "info",
  data: "tick",
};

describe("routeMcpNotificationsToAgent", () => {
  it("starts one turn per resource update with the default message", async () => {
    const { source, emit } = fakeSource();
    const { agent, messages, release } = gatedAgent();
    await routeMcpNotificationsToAgent(source, { agent });

    emit(updated("mail://inbox"));

    await vi.waitFor(() =>
      expect(messages).toEqual([
        'MCP server "inbox" reports that the resource mail://inbox was updated.',
      ]),
    );
    release();
  });

  it("runs turns one at a time in arrival order", async () => {
    const { source, emit } = fakeSource();
    const { agent, messages, release } = gatedAgent();
    const route = await routeMcpNotificationsToAgent(source, { agent });

    emit(updated("a://1"));
    emit(updated("a://2"));
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    release();
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    release();
    await route.idle();

    expect(messages.map((m) => m.match(/a:\/\/\d/)?.[0])).toEqual(["a://1", "a://2"]);
  });

  it("ignores log records unless their kind is routed", async () => {
    const { source, emit } = fakeSource();
    const { agent, messages } = gatedAgent();
    await routeMcpNotificationsToAgent(source, { agent });

    emit(log);

    expect(messages).toEqual([]);
  });

  it("skips a notification the filter rejects", async () => {
    const { source, emit } = fakeSource();
    const { agent, messages, release } = gatedAgent();
    const route = await routeMcpNotificationsToAgent(source, {
      agent,
      filter: (n) => n.kind === "resource_updated" && n.uri.startsWith("mail://"),
    });

    emit(updated("file:///tmp/x"));
    emit(updated("mail://inbox"));
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    release();
    await route.idle();

    expect(messages[0]).toContain("mail://inbox");
  });

  it("uses the prompt builder's message and skips when it returns undefined", async () => {
    const { source, emit } = fakeSource();
    const { agent, messages, release } = gatedAgent();
    const route = await routeMcpNotificationsToAgent(source, {
      agent,
      kinds: ["resource_updated", "log_message"],
      prompt: (n) => (n.kind === "resource_updated" ? `Triage ${n.uri}` : undefined),
    });

    emit(log);
    emit(updated("mail://inbox"));
    await vi.waitFor(() => expect(messages).toEqual(["Triage mail://inbox"]));
    release();
    await route.idle();
  });

  it("reports a failed turn to onError and keeps routing", async () => {
    const { source, emit } = fakeSource();
    const errors: unknown[] = [];
    const messages: string[] = [];
    const agent: AgentLike = {
      agentId: "flaky",
      send: (message) => {
        messages.push(String(message));
        return messages.length === 1
          ? Promise.reject(new Error("provider down"))
          : Promise.resolve({
              status: "finished",
              stream: async function* () {},
              wait: () => Promise.resolve({ status: "finished" } as RunResult),
              cancel: () => Promise.resolve(),
            });
      },
    };
    const route = await routeMcpNotificationsToAgent(source, {
      agent,
      onError: (error) => errors.push(error),
    });

    emit(updated("a://1"));
    emit(updated("a://2"));
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    await route.idle();

    expect(errors.map((e) => (e as Error).message)).toEqual(["provider down"]);
  });

  it("passes a lost notification stream to onError", async () => {
    const { source, loseStream } = fakeSource();
    const { agent } = gatedAgent();
    const errors: unknown[] = [];
    await routeMcpNotificationsToAgent(source, { agent, onError: (e) => errors.push(e) });

    loseStream(new NetworkError("gone", { code: "mcp_notification_stream_lost" }));

    expect((errors[0] as NetworkError).code).toBe("mcp_notification_stream_lost");
  });

  it("stops listening when stop() is called", async () => {
    const { source, stopped } = fakeSource();
    const { agent } = gatedAgent();
    const route = await routeMcpNotificationsToAgent(source, { agent });

    route.stop();

    expect(stopped()).toBe(true);
  });

  it("refuses an agent without send()", async () => {
    const { source } = fakeSource();

    const error = await routeMcpNotificationsToAgent(source, {
      agent: {} as AgentLike,
    }).catch((e: unknown) => e);

    expect((error as { code?: string }).code).toBe("mcp_route_invalid");
  });
});

describe("describeMcpNotification", () => {
  it("names the server and the change for a list change", () => {
    expect(
      describeMcpNotification({
        serverName: "docs",
        method: "notifications/prompts/list_changed",
        kind: "prompt_list_changed",
      }),
    ).toBe('MCP server "docs" reports that its list of prompts changed.');
  });

  it("carries the method and params of an unknown notification", () => {
    expect(
      describeMcpNotification({
        serverName: "docs",
        method: "notifications/custom/ping",
        kind: "other",
        params: { n: 1 },
      }),
    ).toBe('MCP server "docs" sent notifications/custom/ping: {"n":1}');
  });
});
