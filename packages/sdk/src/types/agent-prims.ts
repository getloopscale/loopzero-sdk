/**
 * Owner: `internal/agent-loop/` (3 of 11 importers). Derived from the import graph, not
 * declared — `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * Type-leaf — primitives shared between `agent.ts`, `run.ts`, and
 * `messages.ts`. Extracted to break LOW type-only cycles #5 and #7
 * (audit `architecture-output/final_report.md`) per plan
 * arch-review-fixes-2026-06-06 § Phase 4 / T4.1 (D438).
 *
 * Public surface unchanged — `types/agent.ts` re-exports these from this
 * leaf so `import type { ModelSelection, CustomTool } from "loopzero-sdk"`
 * keeps resolving.
 *
 * @public
 */

/**
 * One slot in a {@link ModelSelection.params} array.
 *
 * The `thinking` param sets the reasoning effort and takes a non-empty value, for example
 * `{ id: "thinking", value: "high" }`. An empty or whitespace-only value is refused with a
 * `ConfigurationError` (code `invalid_model_param`) at `Agent.create` and at a `send` override,
 * before any request. To request no reasoning, leave the `thinking` param out.
 *
 * @public
 */
export interface ModelParameterValue {
  id: string;
  value: string;
}

/**
 * The processing tier a request asks the provider for. `"priority"` buys faster processing on the
 * same model at a higher price, `"flex"` cheaper and slower processing, `"default"` the standard
 * tier. Each provider maps it to its own wire field; see {@link ModelSelection.serviceTier}.
 *
 * @public
 */
export type ServiceTier = "default" | "flex" | "priority";

/**
 * Identifies a model plus optional per-model parameters (e.g. reasoning effort).
 *
 * Use `LoopZero.models.list()` to discover valid ids and parameter definitions.
 *
 * @public
 */
export interface ModelSelection {
  id: string;
  params?: ModelParameterValue[];
  /**
   * The service tier every request of the run asks for, on the same model. Set it on the agent's
   * model for every run, or on `SendOptions.model` for one send (which, like any send model, the
   * agent keeps for its later sends). Absent sends no tier and the provider uses its default.
   *
   * How each provider receives it:
   * - `openai`, `openrouter` and `gemini` (OpenRouter): `service_tier` with the same value.
   * - `google` (Gemini OpenAI-compatible endpoint): `service_tier` for `"flex"` and `"priority"`;
   *   `"default"` sends nothing, which is that endpoint's standard tier.
   * - `anthropic`: `"priority"` sends `speed: "fast"` (fast mode, same model); `"default"` sends
   *   nothing; `"flex"` is refused, Anthropic has no flex tier.
   * - Every other provider: `"default"` sends nothing; `"flex"` and `"priority"` are refused.
   *
   * A refusal is a `ConfigurationError` with code `service_tier_unsupported` naming the provider,
   * raised before the request is sent: the run ends with that error rather than running on a tier
   * it did not ask for, and the model is never swapped. A value outside {@link ServiceTier} is
   * refused at `Agent.create` and at the send with code `invalid_service_tier`. The tier the
   * provider reports serving is on `RunResult.servedServiceTier`.
   */
  serviceTier?: ServiceTier;
  /**
   * M94 — the model's context window, in tokens. Becomes the window resolver's `override`.
   *
   * It exists for models with NO catalog entry: without it, a 400k model was budgeted against the
   * 128k floor and compacted ~3x more than it needed to. A value above what the catalog knows is
   * clamped — declaring 10M does not blow past the provider.
   */
  contextWindow?: number;
  /**
   * #332 — the endpoint THIS model should reach, for OpenAI-compatible and local servers.
   *
   * Without it the base URL came only from a process-wide env var (`OLLAMA_HOST`) or the provider
   * profile's shipped default, so every `ollama/*` model in a process shared one host — an app
   * could not run a small model on localhost and a large one on a GPU box.
   *
   * It outranks the env var deliberately: with the env var winning, whoever set it for one model
   * would keep hijacking every other one, which is the same bug wearing a hat.
   *
   * Leaving it unset keeps the zero-config path exactly as it was — `ollama/qwen2.5:3b` still
   * resolves to `http://localhost:11434` from the profile, with no key and no setup.
   *
   * URLs containing credentials (userinfo before `@`) are refused with a `ConfigurationError`
   * (code `invalid_model_url`) at `Agent.create` and at a `send` override, before any request.
   * Pass credentials via `apiKey` or `providers.apiKeys` instead.
   */
  url?: string;
}

/**
 * SE12 — a read-only, text-only projection of one turn of the run's conversation,
 * exposed to a tool handler via `ctx.messages`. Content is flattened to text; tool
 * calls / results and non-text parts are dropped, and turns that project to empty
 * text are omitted. Consumed by `defineSubAgent`'s `messageFilter` to forward
 * (a subset of) the supervisor transcript to a subagent.
 *
 * `role` includes `"system"` for type-completeness with the wire message shape,
 * but the system prompt travels on a separate request field — a `"system"` entry
 * does NOT appear in the current projection.
 *
 * @public
 */
export interface ToolContextMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * A schema in the Standard Schema shape (`~standard.validate`), which Zod 4, Valibot and ArkType
 * implement. Used to check the data a resume hands to a suspended tool.
 *
 * @public
 */
export interface ToolResumeSchema {
  readonly "~standard": {
    readonly validate: (value: unknown) => ToolResumeSchemaResult | Promise<ToolResumeSchemaResult>;
  };
}

/** What a {@link ToolResumeSchema} returns: the parsed value, or the issues that refused it. @public */
export type ToolResumeSchemaResult =
  | { readonly value: unknown; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ readonly message: string }> };

/**
 * Local function tool declared per-agent via {@link AgentOptions.tools}. The
 * handler runs in-process; no MCP server is involved. The SDK serializes
 * `name`, `description`, and `inputSchema` into the model's tool catalog.
 *
 * Handlers MUST be re-passed on `Agent.resume()` because closures cannot be
 * persisted. The tool catalog (name + description + schema) is NOT serialized.
 *
 * @public
 */
export interface CustomTool {
  /**
   * Tool name surfaced to the LLM. Must match `^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`
   * and must not collide with `shell`, `memory_search`, `memory_get`, or any
   * `mcp_*` prefix (reserved for the SDK's built-in tools).
   */
  name: string;
  /** Description surfaced to the LLM. Required — drives tool-selection accuracy. */
  description: string;
  /** JSON Schema (Draft-7 subset) describing the `input` argument. Must be `type: "object"`. */
  inputSchema: Record<string, unknown>;
  /**
   * `true` makes this a terminal tool: the first call whose handler returns (does not throw) ends
   * the run as `finished`, with the handler's text as `RunResult.result`, and the model is not
   * called again. Use it for a "submit the answer" tool, so a model that keeps calling it after a
   * valid submission cannot run the iteration budget out. A call that throws is reported to the
   * model as an error result and the run goes on, so the model can correct the input and call the
   * tool again. Other tools called in the same step still run first. The `stop` hook fires as on
   * any clean finish. The OpenAI Agents SDK calls this `tool_use_behavior: "stop_on_first_tool"`
   * and LangChain `return_direct`. Default `false`.
   */
  endsRun?: boolean;
  /**
   * `true` when running the tool twice with the same input does no more than running it once. A
   * durable turn (`AgentOptions.runLeases`) whose process died while this tool ran runs it again
   * when the turn is recovered; a tool without it gets the error result "interrupted by a restart"
   * instead, and the model decides what to do. Default `false`.
   */
  idempotent?: boolean;
  /**
   * The longest result of this tool, in characters, that reaches the model whole. A longer result
   * is saved and the model gets a preview and an id to read the rest with `read_tool_result`
   * (`AgentOptions.toolResultOffload`). A positive integer; default
   * `AgentOptions.toolResultOffload.maxChars`. Ignored when `toolResultOffload` is `false`.
   */
  maxResultChars?: number;
  /**
   * getloopscale/loopzero-sdk#215: `true` runs the tool in the background. A call returns at once
   * with a job id, so the model can answer the user while the tool works; the handler runs on its
   * own `AbortSignal`, which a `background_job_cancel` call or `agent.dispose()` aborts. When the
   * handler returns or throws, the agent gets a follow-up turn whose message carries the result and
   * whose user record is stamped `origin: { kind: "task-notification", taskId }`. The agent also
   * declares `background_jobs`, `background_job_result` and `background_job_cancel`. Cannot be
   * combined with `endsRun` (`background_tool_ends_run`). Default `false`.
   */
  background?: boolean;
  /**
   * Checks the `resumeData` of a decision that resumes a call this tool suspended (`ctx.suspend`).
   * Any Standard Schema works (Zod 4, Valibot, ArkType). A value that fails it rejects the resuming
   * send with `ConfigurationError` (`tool_resume_data_invalid`) before anything is written. The
   * tool receives `resumeData` as the caller passed it, so a schema that transforms its input
   * does not change what the tool sees.
   */
  resumeSchema?: ToolResumeSchema;
  /**
   * Local handler invoked when the model emits `tool_use` for this tool.
   * Returns a string OR structured content blocks (SE7 — text + image, e.g. a
   * screenshot) that become the `tool_result.content` surfaced back to the
   * model. Throws → SDK converts to `tool_result` with `isError: true` and the
   * error `message` as content; throw a `ToolError` to carry a clean message or
   * multimodal error content. #65 — an optional 2nd `ToolContext` argument
   * carries the run's `AbortSignal`; single-argument handlers are unaffected. M7
   * — the same `ctx` also carries an optional user `context` (provided once via
   * `SendOptions.context`), so shared config like a `projectRoot` is read by
   * every tool instead of baked into each factory. SE12 — `ctx.messages` is a
   * read-only, text-only projection of the current turn's transcript (see
   * {@link ToolContextMessage}); `defineSubAgent`'s `messageFilter` consumes it.
   * #119 — `ctx.threadId` is the run's session identity (the key passed to
   * `Agent.getOrCreate(sessionId, …)`, or the agent's own id), so a stateful tool
   * shared across sessions can scope its state per session instead of leaking it.
   * `ctx.suspend(payload)` pauses the call and ends the run `deferred` until a decision resumes it;
   * the tool then runs again with the same input, `ctx.resumeData` and `ctx.suspendedPayload` set
   * (see {@link ToolContext}).
   */
  handler: (
    input: Record<string, unknown>,
    ctx?: {
      signal?: AbortSignal;
      context?: unknown;
      messages?: readonly ToolContextMessage[];
      threadId?: string;
      toolCallId?: string;
      resumeData?: unknown;
      suspendedPayload?: unknown;
      suspend?: (payload?: unknown) => never;
    },
  ) =>
    | string
    | import("./content-blocks.js").ToolResultContentBlock[]
    | Promise<string | import("./content-blocks.js").ToolResultContentBlock[]>;
}

/**
 * How the permission engine treats the UNMATCHED verdict.
 *
 * - `default` — ask.
 * - `plan` — read-only.
 * - `acceptEdits` — auto-approve the unmatched verdict, but still honour an explicit `ask` rule.
 * - `bypass` (alias `bypassPermissions`, the Anthropic-exact name) — everything allowed EXCEPT an
 *   explicit `deny`. Never asks.
 *
 * G7 / DIP — defined in this type leaf rather than in `permission-engine.ts`, which is a RUNTIME
 * module. `types/agent.ts`, `types/run.ts` and `types/plugin.ts` all need the union, and each one
 * used to reach into the engine for it: three of the nine violations the `types-dont-import-runtime`
 * rule reported the moment it was able to see type-only edges at all. The engine re-exports it, so
 * `import type { PermissionMode } from "loopzero-sdk"` is unchanged.
 *
 * @public
 */
export type PermissionMode = "default" | "plan" | "acceptEdits" | "bypass" | "bypassPermissions";

/**
 * Operations that may or may not be supported on a given `Run`, or on
 * its parent agent. Kept in this leaf so `errors.ts` can name it without
 * importing `types/run.ts`, which imports `errors.ts`.
 *
 * Runtime-specific availability — query at runtime with `run.supports(op)` and
 * read the human reason via `run.unsupportedReason(op)`.
 *
 * @public
 */
export type RunOperation =
  | "stream"
  | "wait"
  | "cancel"
  | "conversation"
  | "listArtifacts"
  | "downloadArtifact"
  | "runUntil"
  | "runToCompletion"
  | "streamToCompletion"
  | "fork"
  | "usePersonality"
  | "workflow"
  | "settleBackgroundJobs";
