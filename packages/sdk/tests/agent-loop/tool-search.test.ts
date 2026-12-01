/**
 * Tool search (`AgentOptions.toolSearch`), driven through the real `runAgentLoop`.
 *
 * The observable is what the model was asked on each step and what reached the MCP server: a
 * deferred tool must be absent from the request until `tool_search` finds it, present from the
 * next step on, and executed through the same MCP path as any other tool once it is called.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { ConfigurationError } from "../../src/errors.js";
import { runAgentLoop } from "../../src/internal/agent-loop/loop.js";
import type { LlmClient, LlmEvent, LlmFinish, LlmRequest } from "../../src/internal/llm/types.js";
import type { McpClient, McpTool, McpToolCallResult } from "../../src/internal/mcp/client.js";
import { HooksExecutor } from "../../src/internal/runtime/hooks/hooks-executor.js";
import type { CustomTool, ToolSearchSettings } from "../../src/types/agent.js";
import type { SessionMessage } from "../../src/types/session-message.js";
import { removeTempDirRobustSync } from "../helpers/temp-workspace.js";

const CWD = mkdtempSync(join(tmpdir(), "loopzero-tool-search-"));
afterAll(() => {
  removeTempDirRobustSync(CWD);
});

const USAGE = { inputTokens: 1, outputTokens: 1 };

type ToolCall = { name: string; input: Record<string, unknown> };

/** A model that makes the scripted tool calls one step at a time, then answers "done". */
function scriptedLlm(steps: ToolCall[][]): { client: LlmClient; requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  let step = 0;
  const client: LlmClient = {
    name: "scripted",
    async *stream(request: LlmRequest): AsyncGenerator<LlmEvent, LlmFinish, void> {
      // The loop keeps appending to the same message array; keep what THIS step was sent.
      requests.push({ ...request, messages: structuredClone(request.messages) });
      const calls = steps[step] ?? [];
      step += 1;
      if (calls.length === 0) {
        yield { type: "text_delta", text: "done" };
        return { stopReason: "end_turn", text: "done", toolCalls: [], ...USAGE };
      }
      return {
        stopReason: "tool_use",
        text: "",
        ...USAGE,
        toolCalls: calls.map((call, i) => ({
          type: "tool_use" as const,
          id: `call-${step}-${i}`,
          name: call.name,
          input: call.input,
        })),
      };
    },
  };
  return { client, requests };
}

/** An MCP server offering `tools`; records every call that reaches it. */
function fakeServer(name: string, tools: McpTool[]): { client: McpClient; calls: string[] } {
  const calls: string[] = [];
  const client: McpClient = {
    name,
    initialize: () => Promise.resolve(),
    listTools: () => Promise.resolve(tools),
    callTool: (tool: string): Promise<McpToolCallResult> => {
      calls.push(tool);
      return Promise.resolve({ content: [{ type: "text", text: `${tool} ran` }] });
    },
    close: () => Promise.resolve(),
  };
  return { client, calls };
}

const GITHUB_TOOLS: McpTool[] = [
  {
    name: "create_issue",
    description: "Open a new issue in a repository",
    inputSchema: { type: "object" },
  },
  { name: "list_pulls", description: "List pull requests", inputSchema: { type: "object" } },
  { name: "merge_pull", description: "Merge a pull request", inputSchema: { type: "object" } },
];

const CALENDAR_TOOLS: McpTool[] = [
  { name: "create_event", description: "Add a calendar event", inputSchema: { type: "object" } },
];

const echo: CustomTool = {
  name: "echo",
  description: "Repeat the input back",
  inputSchema: { type: "object" },
  handler: () => "echoed",
};

async function drive(options: {
  steps: ToolCall[][];
  toolSearch?: ToolSearchSettings;
  priorMessages?: SessionMessage[];
  customTools?: CustomTool[];
}) {
  const github = fakeServer("github", GITHUB_TOOLS);
  const calendar = fakeServer("calendar", CALENDAR_TOOLS);
  const { client, requests } = scriptedLlm(options.steps);
  const hooks = new HooksExecutor(CWD);
  await hooks.initialize(false);
  const result = await runAgentLoop({
    agentId: "tool-search-agent",
    runId: "tool-search-run",
    model: { id: "stub-model" },
    userMessage: "help me",
    llm: client,
    mcp: new Map([
      ["github", github.client],
      ["calendar", calendar.client],
    ]),
    hooks,
    shellCwd: CWD,
    shellSandbox: false,
    customTools: options.customTools ?? [echo],
    ...(options.toolSearch !== undefined ? { toolSearch: options.toolSearch } : {}),
    ...(options.priorMessages !== undefined ? { priorMessages: options.priorMessages } : {}),
  });
  const toolsOf = (step: number) => (requests[step]?.tools ?? []).map((t) => t.name);
  return { result, requests, toolsOf, githubCalls: github.calls };
}

function toolResultText(request: LlmRequest | undefined): string {
  const last = request?.messages.at(-1);
  if (last === undefined || typeof last.content === "string") return "";
  return last.content
    .map((part) =>
      part.type === "tool_result" && typeof part.content === "string" ? part.content : "",
    )
    .join("\n");
}

describe("tool search keeps deferred tools out of the request until they are found", () => {
  it("sends the whole catalog when auto mode is under its threshold", async () => {
    const { toolsOf } = await drive({ steps: [], toolSearch: { threshold: 10 } });

    expect(toolsOf(0)).toEqual([
      "mcp_github_create_issue",
      "mcp_github_list_pulls",
      "mcp_github_merge_pull",
      "mcp_calendar_create_event",
      "echo",
    ]);
  });

  it("sends only tool_search and the always-loaded tools once the catalog is deferred", async () => {
    const { toolsOf } = await drive({
      steps: [],
      toolSearch: { mode: "always", alwaysLoaded: ["echo"] },
    });

    expect(toolsOf(0)).toEqual(["echo", "tool_search"]);
  });

  it("defers in auto mode when the deferrable count passes the threshold", async () => {
    const { toolsOf } = await drive({ steps: [], toolSearch: { threshold: 2 } });

    expect(toolsOf(0)).toEqual(["tool_search"]);
  });

  it("declares a found tool on the next step and runs its call on the MCP server", async () => {
    const { toolsOf, githubCalls, requests } = await drive({
      steps: [
        [{ name: "tool_search", input: { query: "create github issue" } }],
        [{ name: "mcp_github_create_issue", input: { title: "bug" } }],
      ],
      toolSearch: { mode: "always", maxResults: 1 },
    });

    expect(toolsOf(0)).not.toContain("mcp_github_create_issue");
    expect(toolResultText(requests[1])).toContain("- mcp_github_create_issue: Open a new issue");
    expect(toolsOf(1)).toEqual(["tool_search", "mcp_github_create_issue"]);
    expect(githubCalls).toEqual(["create_issue"]);
    expect(toolResultText(requests[2])).toBe("create_issue ran");
  });

  it("refuses a deferred tool that was never found and never reaches the server", async () => {
    const { githubCalls, requests } = await drive({
      steps: [[{ name: "mcp_github_merge_pull", input: {} }]],
      toolSearch: { mode: "always" },
    });

    expect(githubCalls).toEqual([]);
    expect(toolResultText(requests[1])).toContain("Unknown tool");
  });

  it("loads tools named with select: and reports names that do not exist", async () => {
    const { toolsOf, requests } = await drive({
      steps: [[{ name: "tool_search", input: { query: "select:echo,mcp_github_nope" } }]],
      toolSearch: { mode: "always" },
    });

    expect(toolsOf(1)).toEqual(["tool_search", "echo"]);
    expect(toolResultText(requests[1])).toContain("Not found: mcp_github_nope.");
  });

  it("finds an MCP tool by its server name", async () => {
    const { toolsOf } = await drive({
      steps: [[{ name: "tool_search", input: { query: "calendar" } }]],
      toolSearch: { mode: "always" },
    });

    expect(toolsOf(1)).toContain("mcp_calendar_create_event");
  });

  it("answers an empty query with a tool error the model can read", async () => {
    const { requests, toolsOf } = await drive({
      steps: [[{ name: "tool_search", input: { query: "  " } }]],
      toolSearch: { mode: "always" },
    });

    expect(toolsOf(1)).toEqual(["tool_search"]);
    const last = requests[1]?.messages.at(-1);
    const part = typeof last?.content === "string" ? undefined : last?.content[0];
    expect(part?.type === "tool_result" && part.isError).toBe(true);
  });

  it("keeps a tool the conversation already called loaded on the next turn", async () => {
    const prior: SessionMessage[] = [
      { role: "user", text: "open an issue" },
      {
        role: "assistant",
        text: "[tool call] mcp_github_create_issue",
        parts: [
          { type: "tool_use", id: "old-1", name: "mcp_github_create_issue", input: {} },
          { type: "tool_result", toolUseId: "old-1", content: "created" },
        ],
      },
    ];
    const { toolsOf } = await drive({
      steps: [],
      toolSearch: { mode: "always" },
      priorMessages: prior,
    });

    expect(toolsOf(0)).toEqual(["mcp_github_create_issue", "tool_search"]);
  });

  it("refuses a catalog that already has a tool named tool_search", async () => {
    const clash: CustomTool = { ...echo, name: "tool_search" };

    const error = await drive({
      steps: [],
      toolSearch: { mode: "always" },
      customTools: [clash],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).code).toBe("tool_search_name_taken");
  });
});
