import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { Agent } from "../src/agent.js";
import { Tool } from "../src/define-tool.js";
import { ConfigurationError } from "../src/errors.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { AgentOptions, CustomTool } from "../src/types/agent.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

/*
 * getloopscale/loopzero-sdk#233: a tool result over the size limit does not reach the model whole.
 * The full text is saved, the model gets its head, its tail and an id, and `read_tool_result` reads
 * any part of it back. Driven through `Agent.create` against the scripted model server, so the real
 * agent loop runs.
 */

const MARKER = "MIDDLE-7f3";
// The marker sits in the middle, far from the head and the tail the preview shows.
const BIG = `${"a".repeat(500_000)}${MARKER}${"a".repeat(499_990)}`;

function offloadId(toolUseId: string, content: string): string {
  return `${toolUseId}-${createHash("sha256").update(content).digest("hex").slice(0, 16)}`;
}

let workspace: TempWorkspace;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await workspace.cleanup();
});

function textTool(name: string, text: string, extra: Partial<CustomTool> = {}): CustomTool {
  return {
    ...Tool.create({
      name,
      description: `returns ${text.length} characters`,
      inputSchema: z.object({}),
      handler: () => text,
    }),
    ...extra,
  };
}

async function setup(
  steps: Parameters<typeof startScriptedModelServer>[0]["steps"],
  options: Partial<AgentOptions>,
) {
  const server = await startScriptedModelServer({ steps });
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: workspace.cwd },
    ...options,
  });
  cleanups.push(async () => {
    await agent.dispose();
    await server.close();
  });
  return { agent, server };
}

/** The text the model received for the tool result answering `toolUseId`, from one request. */
function toolResultText(
  request: { messages: ReadonlyArray<{ role: string; content: unknown }> },
  toolUseId: string,
): string {
  for (const message of request.messages) {
    if (
      message.role === "tool" &&
      (message as { tool_call_id?: string }).tool_call_id === toolUseId
    ) {
      return typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content);
    }
  }
  throw new Error(`no tool result for ${toolUseId} in the request`);
}

function declaredToolNames(request: { tools?: unknown }): string[] {
  const tools = (request.tools ?? []) as Array<{ function?: { name?: string }; name?: string }>;
  return tools.map((tool) => tool.function?.name ?? tool.name ?? "");
}

describe("a tool result over the size limit", () => {
  it("reaches the model as a preview with an id, and read_tool_result reads the rest back", async () => {
    const id = offloadId("c1", BIG);
    const { agent, server } = await setup(
      [
        { toolCalls: [{ name: "big", input: {}, id: "c1" }] },
        {
          toolCalls: [
            { name: "read_tool_result", input: { id, offset: 500_000, limit: 10 }, id: "c2" },
          ],
        },
        { text: "done" },
      ],
      { tools: [textTool("big", BIG)] },
    );

    const run = await agent.send("go");
    const result = await run.wait();

    expect(result.status).toBe("finished");
    expect(server.requests).toHaveLength(3);
    const preview = toolResultText(server.requests[1]!, "c1");
    expect(preview.length).toBeLessThan(10_000);
    expect(preview).toContain(id);
    expect(preview).toContain("1000000");
    expect(preview).not.toContain(MARKER);
    expect(declaredToolNames(server.requests[0]!)).not.toContain("read_tool_result");
    expect(declaredToolNames(server.requests[1]!)).toContain("read_tool_result");
    expect(toolResultText(server.requests[2]!, "c2")).toContain(MARKER);
  });

  it("stays readable in a later send of the same session", async () => {
    const id = offloadId("c1", BIG);
    const { agent, server } = await setup(
      [
        { toolCalls: [{ name: "big", input: {}, id: "c1" }] },
        { text: "saved" },
        {
          toolCalls: [
            { name: "read_tool_result", input: { id, offset: 500_000, limit: 10 }, id: "c2" },
          ],
        },
        { text: "done" },
      ],
      { tools: [textTool("big", BIG)] },
    );

    await (await agent.send("go")).wait();
    await (await agent.send("read the middle")).wait();

    expect(declaredToolNames(server.requests[2]!)).toContain("read_tool_result");
    expect(toolResultText(server.requests[3]!, "c2")).toContain(MARKER);
  });

  it("uses the tool's own maxResultChars over the default", async () => {
    const text = "b".repeat(500);
    const { agent, server } = await setup(
      [{ toolCalls: [{ name: "small", input: {}, id: "c1" }] }, { text: "done" }],
      { tools: [textTool("small", text, { maxResultChars: 100 })] },
    );

    await (await agent.send("go")).wait();

    expect(toolResultText(server.requests[1]!, "c1")).toContain(offloadId("c1", text));
  });

  it("reaches the model whole when toolResultOffload is false", async () => {
    const { agent, server } = await setup(
      [{ toolCalls: [{ name: "big", input: {}, id: "c1" }] }, { text: "done" }],
      { tools: [textTool("big", BIG)], toolResultOffload: false },
    );

    await (await agent.send("go")).wait();

    expect(toolResultText(server.requests[1]!, "c1")).toContain(MARKER);
  });
});

describe("reading an offloaded result back", () => {
  it("returns the slice itself when the read is as long as the limit allows", async () => {
    // A 10,000-character limit and the reader's default limit of 20,000: the slice is capped at the
    // limit, and its header must not make the reader's own result go through offload again.
    const text = `${"c".repeat(30_000)}${MARKER}${"c".repeat(20_000)}`;
    const id = offloadId("c1", text);
    const { agent, server } = await setup(
      [
        { toolCalls: [{ name: "big", input: {}, id: "c1" }] },
        { toolCalls: [{ name: "read_tool_result", input: { id, offset: 25_000 }, id: "r1" }] },
        { text: "done" },
      ],
      { tools: [textTool("big", text)], toolResultOffload: { maxChars: 10_000 } },
    );

    await (await agent.send("go")).wait();

    const read = toolResultText(server.requests[2]!, "r1");
    expect(read).not.toContain("[tool result offloaded:");
    expect(read).toContain(MARKER);
  });
});

describe("a tool result of text and image blocks over the limit", () => {
  it("has its text offloaded and keeps its image", async () => {
    const { offloadLargeToolResults } = await import(
      "../src/internal/agent-loop/tool-result-offload.js"
    );
    const { LocalFilesystem } = await import("../src/filesystem/local-filesystem.js");
    const image = {
      type: "image" as const,
      source: { type: "base64" as const, media_type: "image/png", data: "iVBORw0KGgo=" },
    };
    const result = await offloadLargeToolResults(
      [{ type: "tool_result", toolUseId: "c1", content: [{ type: "text", text: BIG }, image] }],
      [{ type: "tool_use", id: "c1", name: "shot", input: {} }],
      [],
      { maxChars: 80_000, backend: new LocalFilesystem({ basePath: workspace.cwd }) },
    );

    const content = (result.parts[0] as { content: unknown }).content as Array<{
      type: string;
      text?: string;
    }>;
    expect(result.offloaded).toBe(true);
    expect(content.filter((block) => block.type === "image")).toEqual([image]);
    const text = content
      .flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []))
      .join("");
    expect(text).toContain(offloadId("c1", BIG));
    expect(text).not.toContain(MARKER);
  });
});

describe("a tool result under the size limit", () => {
  it("reaches the model unchanged, and read_tool_result is not declared", async () => {
    const text = "c".repeat(1_000);
    const { agent, server } = await setup(
      [{ toolCalls: [{ name: "small", input: {}, id: "c1" }] }, { text: "done" }],
      { tools: [textTool("small", text)] },
    );

    await (await agent.send("go")).wait();

    expect(toolResultText(server.requests[1]!, "c1")).toBe(text);
    expect(declaredToolNames(server.requests[1]!)).not.toContain("read_tool_result");
  });
});

describe("invalid offload settings", () => {
  it("rejects a toolResultOffload.maxChars that is not a positive integer", async () => {
    const server = await startScriptedModelServer({ steps: [] });
    cleanups.push(() => server.close());
    await expect(
      Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd },
        toolResultOffload: { maxChars: 0 },
      }),
    ).rejects.toMatchObject({ name: ConfigurationError.name, code: "invalid_tool_result_offload" });
  });

  it("rejects a tool maxResultChars that is not a positive integer", async () => {
    const server = await startScriptedModelServer({ steps: [] });
    cleanups.push(() => server.close());
    await expect(
      Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd },
        tools: [textTool("small", "x", { maxResultChars: 1.5 })],
      }),
    ).rejects.toMatchObject({ name: ConfigurationError.name, code: "invalid_max_result_chars" });
  });

  it("rejects a custom tool named read_tool_result while offload is on", async () => {
    const server = await startScriptedModelServer({ steps: [] });
    cleanups.push(() => server.close());
    await expect(
      Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd },
        tools: [textTool("read_tool_result", "x")],
      }),
    ).rejects.toMatchObject({
      name: ConfigurationError.name,
      code: "tool_result_offload_name_taken",
    });
  });
});
