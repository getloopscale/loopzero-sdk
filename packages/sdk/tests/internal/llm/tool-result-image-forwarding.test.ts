/** A model that takes images sees the ones a tool answers with, on the wires that can carry them. */
import { describe, expect, it } from "vitest";

import { buildOpenAIBody } from "../../../src/internal/llm/openai-request-body.js";
import { buildResponsesBody } from "../../../src/internal/llm/responses.js";
import type { LlmRequest } from "../../../src/internal/llm/types.js";

const image = (data: string) => ({
  type: "image" as const,
  source: { type: "base64" as const, media_type: "image/png", data },
});

/** Two calls in one round: an MCP server and a custom tool, each answering with an image. */
const request = (model: string): LlmRequest =>
  ({
    model,
    messages: [
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "call_0", name: "mcp_browser_screenshot", input: {} },
          { type: "tool_use", id: "call_1", name: "view_image", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            toolUseId: "call_0",
            content: [{ type: "text", text: "### Page" }, image("AAAA")],
          },
          { type: "tool_result", toolUseId: "call_1", content: [image("BBBB")] },
        ],
      },
    ],
  }) as LlmRequest;

describe("an image in a tool result for a model that takes images", () => {
  it("stays in the result on the Responses API", () => {
    const { input } = buildResponsesBody(request("gpt-6-luna"));

    expect((input as unknown[]).slice(2)).toEqual([
      {
        type: "function_call_output",
        call_id: "call_0",
        output: [
          { type: "input_text", text: "### Page" },
          { type: "input_image", image_url: "data:image/png;base64,AAAA" },
        ],
      },
      {
        type: "function_call_output",
        call_id: "call_1",
        output: [{ type: "input_image", image_url: "data:image/png;base64,BBBB" }],
      },
    ]);
  });

  it("follows every tool message on chat completions, whose tool role is text only", () => {
    const { messages } = buildOpenAIBody(request("openai/gpt-4o"), "openrouter");

    expect((messages as unknown[]).slice(1)).toEqual([
      {
        role: "tool",
        tool_call_id: "call_0",
        content: "### Page\n[image 1, shown after the tool results]",
      },
      { role: "tool", tool_call_id: "call_1", content: "[image 2, shown after the tool results]" },
      {
        role: "user",
        content: [
          { type: "text", text: "Images from the tool results above, in order:" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          { type: "image_url", image_url: { url: "data:image/png;base64,BBBB" } },
        ],
      },
    ]);
  });

  it("is left out for a model that takes text only", () => {
    const { messages } = request("openai/gpt-3.5-turbo");
    const mcpOnly = messages.map((one) => ({ ...one, content: one.content.slice(0, 1) }));
    const body = { model: "openai/gpt-3.5-turbo", messages: mcpOnly } as LlmRequest;

    expect(JSON.stringify(buildOpenAIBody(body, "openrouter"))).not.toContain("AAAA");
    expect(JSON.stringify(buildResponsesBody(body))).not.toContain("AAAA");
  });
});
