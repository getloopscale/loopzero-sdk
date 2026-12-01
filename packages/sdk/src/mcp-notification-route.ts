/**
 * MCP notifications as an external trigger: each notification an MCP server pushes, of the kinds
 * the application chose, becomes one agent turn. Published through `loopzero-sdk/mcp`.
 *
 *   import { Agent } from "loopzero-sdk";
 *   import { connectMcpServer, routeMcpNotificationsToAgent } from "loopzero-sdk/mcp";
 *
 *   const inbox = await connectMcpServer("inbox", { url: "https://mcp.example.com/mcp" });
 *   await inbox.subscribeResource("mail://inbox");
 *   const agent = await Agent.create({ model: { id: "openai/gpt-4o-mini" } });
 *   const route = await routeMcpNotificationsToAgent(inbox, { agent });
 *   // ... later
 *   route.stop();
 *
 * @packageDocumentation
 */
import { ConfigurationError } from "./errors.js";
import { diag } from "./internal/diagnostics.js";
import type { McpServerNotification } from "./internal/mcp/notifications.js";
import type { AgentLike } from "./types/agent-like.js";
import type { RunResult, SDKUserMessage, SendOptions } from "./types/run.js";

type NotificationKind = McpServerNotification["kind"];

/** The source a route listens to: what `connectMcpServer` returns satisfies it. @public */
export interface McpNotificationSource {
  watchNotifications(
    listener: (notification: McpServerNotification) => void | Promise<void>,
    options?: { onStreamLost?: (error: import("./errors.js").NetworkError) => void },
  ): Promise<() => void>;
}

/**
 * Options for {@link routeMcpNotificationsToAgent}.
 *
 * @public
 */
export interface McpNotificationRouteOptions {
  /** The agent that runs one turn per routed notification. */
  agent: AgentLike;
  /**
   * Kinds that start a turn. Default: `resource_updated`, `resource_list_changed`,
   * `tool_list_changed` and `prompt_list_changed`. Logs and progress are left out by default
   * because they are chatter about a request, not events in the world.
   */
  kinds?: readonly NotificationKind[];
  /** A further test after `kinds`; return false to skip the notification. */
  filter?: (notification: McpServerNotification) => boolean;
  /**
   * The user message of the turn. Default {@link describeMcpNotification}. Return `undefined` to
   * skip the notification.
   */
  prompt?: (notification: McpServerNotification) => string | SDKUserMessage | undefined;
  /** Passed to every `agent.send`. */
  sendOptions?: SendOptions;
  /** Called with each finished turn. */
  onRun?: (result: RunResult, notification: McpServerNotification) => void;
  /**
   * Called when a turn fails (`send` or `wait` rejected) or the http notification stream is lost.
   * Default: reported on the diagnostics channel. A failure never stops the route.
   */
  onError?: (error: unknown, notification: McpServerNotification | undefined) => void;
}

/** A running route. @public */
export interface McpNotificationRoute {
  /** Stops listening. Turns already queued still run; `idle()` waits for them. */
  stop(): void;
  /** Resolves when every turn queued so far has finished. */
  idle(): Promise<void>;
}

const DEFAULT_KINDS: readonly NotificationKind[] = [
  "resource_updated",
  "resource_list_changed",
  "tool_list_changed",
  "prompt_list_changed",
];

/**
 * A plain-English account of a notification, used as the default turn message. It names the
 * server and the change; it does not carry the resource content, which the agent reads with its
 * own tools if it needs to.
 *
 * @public
 */
export function describeMcpNotification(notification: McpServerNotification): string {
  const from = `MCP server "${notification.serverName}"`;
  switch (notification.kind) {
    case "resource_updated":
      return `${from} reports that the resource ${notification.uri} was updated.`;
    case "resource_list_changed":
      return `${from} reports that its list of resources changed.`;
    case "tool_list_changed":
      return `${from} reports that its list of tools changed.`;
    case "prompt_list_changed":
      return `${from} reports that its list of prompts changed.`;
    case "log_message":
      return `${from} logged at ${notification.level}: ${JSON.stringify(notification.data)}`;
    case "progress":
      return `${from} reports progress ${notification.progress}${notification.total !== undefined ? ` of ${notification.total}` : ""}${notification.message !== undefined ? `: ${notification.message}` : ""}.`;
    case "cancelled":
      return `${from} cancelled request ${String(notification.requestId)}${notification.reason !== undefined ? `: ${notification.reason}` : ""}.`;
    default:
      return `${from} sent ${notification.method}: ${JSON.stringify(notification.params ?? null)}`;
  }
}

function reportFailure(error: unknown, notification: McpServerNotification | undefined): void {
  const text = error instanceof Error ? error.message : String(error);
  const what = notification === undefined ? "notification stream" : notification.method;
  diag(`[loopzero-sdk] MCP notification route (${what}) failed: ${text}\n`);
}

/**
 * Routes a server's notifications to an agent: each one that passes `kinds` and `filter` becomes
 * one `agent.send`, and the turns run one at a time in arrival order, so a burst of updates does
 * not start concurrent turns on one agent. Resolves once the notification channel is open.
 *
 * @public
 */
export async function routeMcpNotificationsToAgent(
  source: McpNotificationSource,
  options: McpNotificationRouteOptions,
): Promise<McpNotificationRoute> {
  if (typeof options.agent?.send !== "function") {
    throw new ConfigurationError(
      "routeMcpNotificationsToAgent: `agent` must have a send() method",
      {
        code: "mcp_route_invalid",
      },
    );
  }
  const kinds = new Set(options.kinds ?? DEFAULT_KINDS);
  const onError = options.onError ?? reportFailure;
  const prompt = options.prompt ?? describeMcpNotification;
  let queue: Promise<void> = Promise.resolve();
  const runTurn = async (notification: McpServerNotification, message: string | SDKUserMessage) => {
    try {
      const run = await options.agent.send(message, options.sendOptions);
      const result = await run.wait();
      options.onRun?.(result, notification);
    } catch (error) {
      onError(error, notification);
    }
  };
  const stop = await source.watchNotifications(
    (notification) => {
      if (!kinds.has(notification.kind)) return;
      if (options.filter !== undefined && !options.filter(notification)) return;
      const message = prompt(notification);
      if (message === undefined) return;
      queue = queue.then(() => runTurn(notification, message));
    },
    { onStreamLost: (error) => onError(error, undefined) },
  );
  return { stop, idle: () => queue };
}
