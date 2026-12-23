/**
 * getloopscale/loopzero-sdk#233: offload of tool results too large for the model.
 *
 * A tool result whose text is longer than the limit (`AgentOptions.toolResultOffload.maxChars`, or
 * the tool's own `CustomTool.maxResultChars`) is saved whole to a filesystem backend, and the model
 * gets its head, its tail, its length and an id. From the first offloaded result on, the run
 * declares `read_tool_result`, which reads any slice of a saved result by id. The tool is appended
 * to the run's tool list, never inserted, so the request prefix stays stable for prompt caching.
 *
 * The id is `<toolUseId>-<first 16 hex of the SHA-256 of the text>`. It is stable for the same call
 * and text, so a replayed or resumed step writes the same file, and two providers that reuse a
 * short tool-use id (`call_0`) cannot overwrite each other's results.
 *
 * Internal module, not part of the public API.
 */

import { createHash } from "node:crypto";

import { ConfigurationError } from "../../errors.js";
import type { FilesystemBackend } from "../../filesystem/types.js";
import type { ToolResultOffloadOptions } from "../../types/run.js";
import type { LlmContentPart, LlmMessage, LlmToolCallPart } from "../llm/types.js";
import type { ResolvedTool } from "./types.js";

/** The model-facing name of the reader tool. */
export const READ_TOOL_RESULT_TOOL_NAME = "read_tool_result";

/** Default limit: about 20,000 tokens at four characters per token. */
export const DEFAULT_TOOL_RESULT_MAX_CHARS = 80_000;

const HEAD_CHARS = 3_000;
const TAIL_CHARS = 1_000;
const DEFAULT_READ_CHARS = 20_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}-[0-9a-f]{16}$/;
// The first line of every preview. A later send finds offloaded results in its history by it.
const PREVIEW_PREFIX = "[tool result offloaded:";

/** What the loop needs to offload: the resolved limit and where to save. @internal */
export interface ToolResultOffloadSettings {
  readonly maxChars: number;
  readonly backend: FilesystemBackend;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * @throws ConfigurationError `invalid_tool_result_offload` when `maxChars` is set and is not a
 *   positive integer.
 */
export function validateToolResultOffload(
  options: ToolResultOffloadOptions | false | undefined,
): void {
  if (options === undefined || options === false) return;
  if (options.maxChars !== undefined && !isPositiveInteger(options.maxChars)) {
    throw new ConfigurationError(
      `toolResultOffload.maxChars must be a positive integer, got ${String(options.maxChars)}`,
      { code: "invalid_tool_result_offload" },
    );
  }
}

/**
 * @throws ConfigurationError `invalid_max_result_chars` when a tool's `maxResultChars` is set and is
 *   not a positive integer, and `tool_result_offload_name_taken` when offload is on and a custom
 *   tool is named `read_tool_result`.
 */
export function validateOffloadTools(
  tools: ReadonlyArray<{ name: string; maxResultChars?: number }> | undefined,
  offload: ToolResultOffloadOptions | false | undefined,
): void {
  for (const tool of tools ?? []) {
    if (tool.maxResultChars !== undefined && !isPositiveInteger(tool.maxResultChars)) {
      throw new ConfigurationError(
        `tool "${tool.name}": maxResultChars must be a positive integer, got ${String(tool.maxResultChars)}`,
        { code: "invalid_max_result_chars" },
      );
    }
    if (offload !== false && tool.name === READ_TOOL_RESULT_TOOL_NAME) {
      throw new ConfigurationError(
        `a custom tool is named "${READ_TOOL_RESULT_TOOL_NAME}", which tool-result offload declares; rename it or set toolResultOffload: false`,
        { code: "tool_result_offload_name_taken" },
      );
    }
  }
}

function offloadId(toolUseId: string, text: string): string {
  const safeCallId = toolUseId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128) || "call";
  return `${safeCallId}-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}

function fileFor(id: string): string {
  return `${id}.txt`;
}

function preview(id: string, text: string, maxChars: number): string {
  // A preview never exceeds the limit it enforces, so a small per-tool limit stays small.
  const head = Math.min(HEAD_CHARS, Math.floor(maxChars * 0.6));
  const tail = Math.min(TAIL_CHARS, Math.floor(maxChars * 0.2));
  const omitted = text.length - head - tail;
  return [
    `${PREVIEW_PREFIX} ${text.length} characters, over the ${maxChars}-character limit. The first ${head} and the last ${tail} characters follow. Read any part with ${READ_TOOL_RESULT_TOOL_NAME} using id "${id}".]`,
    text.slice(0, head),
    `[... ${omitted} characters omitted ...]`,
    tail > 0 ? text.slice(text.length - tail) : "",
  ].join("\n");
}

/** The text of a tool result whose content is text only, or undefined when it carries other parts. */
/** The result's text: the string, or its text blocks joined. Image blocks hold no text. */
function textOf(part: Extract<LlmContentPart, { type: "tool_result" }>): string {
  if (typeof part.content === "string") return part.content;
  return part.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

/**
 * The result with its text replaced by `previewText`. A result of blocks keeps its image blocks, so
 * a screenshot next to a long log still reaches the model while the log is offloaded.
 */
function withPreview(
  part: Extract<LlmContentPart, { type: "tool_result" }>,
  previewText: string,
): LlmContentPart {
  if (typeof part.content === "string") return { ...part, content: previewText };
  const images = part.content.filter((block) => block.type !== "text");
  return { ...part, content: [{ type: "text", text: previewText }, ...images] };
}

/**
 * Replaces every result over its limit with a preview, after saving it whole. `results` is
 * index-aligned with `calls`. Returns the parts to send and whether any result was offloaded.
 */
export async function offloadLargeToolResults(
  results: LlmContentPart[],
  calls: readonly LlmToolCallPart[],
  tools: readonly ResolvedTool[],
  settings: ToolResultOffloadSettings,
): Promise<{ readonly parts: LlmContentPart[]; readonly offloaded: boolean }> {
  let offloaded = false;
  const parts: LlmContentPart[] = [];
  for (const part of results) {
    if (part.type !== "tool_result") {
      parts.push(part);
      continue;
    }
    const toolUseId = part.toolUseId ?? "";
    const name = calls.find((call) => call.id === toolUseId)?.name;
    const limit = tools.find((tool) => tool.name === name)?.maxResultChars ?? settings.maxChars;
    const text = textOf(part);
    // The reader's own result is a slice already capped at `maxChars` plus a header line: offloading
    // it again would hand the model a preview of the part it asked to read.
    if (name === READ_TOOL_RESULT_TOOL_NAME || text.length <= limit) {
      parts.push(part);
      continue;
    }
    const id = offloadId(toolUseId, text);
    await settings.backend.writeFile(fileFor(id), text);
    parts.push(withPreview(part, preview(id, text, limit)));
    offloaded = true;
  }
  return { parts, offloaded };
}

/** True when an earlier turn of the conversation holds an offloaded result. */
export function historyHasOffloadedResult(messages: readonly LlmMessage[]): boolean {
  return messages.some(
    (message) =>
      typeof message.content !== "string" &&
      message.content.some((part) => {
        if (part.type !== "tool_result") return false;
        const text = typeof part.content === "string" ? part.content : JSON.stringify(part.content);
        return text.includes(PREVIEW_PREFIX);
      }),
  );
}

const READ_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["id"],
  properties: {
    id: { type: "string", description: "The id given in the offloaded result's first line." },
    offset: {
      type: "integer",
      minimum: 0,
      description: "First character to read, counted from 0. Default 0.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      description: `How many characters to read. Default ${DEFAULT_READ_CHARS}.`,
    },
  },
};

function readInput(input: Record<string, unknown>): { id: string; offset: number; limit: number } {
  const { id, offset = 0, limit = DEFAULT_READ_CHARS } = input;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw new ConfigurationError(
      `${READ_TOOL_RESULT_TOOL_NAME}: id must be the id from an offloaded result, got ${JSON.stringify(id)}`,
      { code: "read_tool_result_invalid" },
    );
  }
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    throw new ConfigurationError(
      `${READ_TOOL_RESULT_TOOL_NAME}: offset must be an integer of at least 0`,
      {
        code: "read_tool_result_invalid",
      },
    );
  }
  if (!isPositiveInteger(limit)) {
    throw new ConfigurationError(
      `${READ_TOOL_RESULT_TOOL_NAME}: limit must be a positive integer`,
      {
        code: "read_tool_result_invalid",
      },
    );
  }
  return { id, offset, limit };
}

/** The reader tool. A read never returns more than the offload limit, so it cannot overflow either. */
export function buildReadToolResultTool(settings: ToolResultOffloadSettings): ResolvedTool {
  return {
    name: READ_TOOL_RESULT_TOOL_NAME,
    description:
      "Read part of a tool result that was too large to show in full. Pass the id from the result's first line, and an offset and a limit in characters.",
    inputSchema: READ_SCHEMA,
    origin: "custom",
    customHandler: async (input) => {
      const { id, offset, limit } = readInput(input);
      const text = await settings.backend.readFile(fileFor(id));
      const end = Math.min(text.length, offset + Math.min(limit, settings.maxChars));
      const slice = text.slice(offset, end);
      const next = end < text.length ? ` Next offset: ${end}.` : " This is the end.";
      return `[characters ${offset} to ${end} of ${text.length}.${next}]\n${slice}`;
    },
  };
}

/** Appends the reader tool to the run's list once; the list is the one requests declare. */
export function declareReadToolResult(
  tools: ResolvedTool[],
  settings: ToolResultOffloadSettings,
): void {
  if (tools.some((tool) => tool.name === READ_TOOL_RESULT_TOOL_NAME)) return;
  tools.push(buildReadToolResultTool(settings));
}
