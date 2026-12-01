/**
 * `MuseClient` over the Muse Session Protocol (MSP) v1, JSON-RPC 2.0 on stdio
 * (getloopscale/loopzero-sdk#4).
 *
 * The recordings in `tests/fixtures/muse-serve-recordings-2026-12-01/` are real `muse serve`
 * sessions from Muse Code 1.4.25, captured on 2026-12-01: one on Muse's built-in echo provider (a
 * full turn with streamed deltas), one on the meta provider (the turn failed with Meta's HTTP 402
 * for a team billing issue), and the rejection Muse sends for the pre-1.4 line message the earlier
 * client wrote. The replay transport below answers the client from a recording, so the client is
 * tested against what Muse really sent rather than against shapes written for the test.
 *
 * The approval exchange is the one part not recorded: no recorded turn called a tool. Its messages
 * follow `ApprovalRequestParams` and `ApprovalDecideParams` from the schema Muse 1.4.25 exports
 * (`muse schema generate-ts`).
 */

import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import { AgentRunError, AuthenticationError, ConfigurationError } from "../../../src/errors.js";
import { MuseClient, type MuseClientOptions } from "../../../src/internal/llm/muse.js";
import { museCommandId } from "../../../src/internal/llm/muse-protocol.js";
import {
  createStdioMuseTransport,
  type MuseOutboundMessage,
  resolveMuseBinary,
} from "../../../src/internal/llm/muse-transport.js";
import type { LlmFinish, LlmRequest } from "../../../src/internal/llm/types.js";
import {
  hostWith,
  loadRecording,
  replay,
  SESSION_ID,
  scripted,
  TURN_ID,
  turnAck,
  turnCompleted,
} from "../../helpers/muse-host.js";

const fakeSpawn = vi.hoisted(() => ({
  enabled: false,
  writable: true,
  errorOnSpawn: false,
  write: undefined as undefined | (() => void),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      if (!fakeSpawn.enabled) return actual.spawn(...args);
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const stdin = new EventEmitter() as EventEmitter & Record<string, unknown>;
      stdin.writable = fakeSpawn.writable;
      stdin.write = () => {
        fakeSpawn.write?.();
        queueMicrotask(() =>
          stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
        );
        return false;
      };
      stdin.end = () => {};
      child.stdin = stdin;
      child.stdout = new EventEmitter();
      (child.stdout as { setEncoding?: () => void }).setEncoding = () => {};
      child.kill = () => {
        queueMicrotask(() => child.emit("close"));
        return true;
      };
      queueMicrotask(() => child.emit("spawn"));
      if (fakeSpawn.errorOnSpawn) {
        setTimeout(
          () => stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
          1,
        );
      }
      return child as never;
    },
  };
});

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const REQUEST: LlmRequest = {
  model: "muse-spark-1.3",
  system: "You are a terse test assistant.",
  messages: [
    { role: "user", content: [{ type: "text", text: "Reply with the single word pong." }] },
  ],
};

async function run(
  options: MuseClientOptions,
  request: LlmRequest = REQUEST,
): Promise<{ finish: LlmFinish; deltas: string[] }> {
  const gen = new MuseClient(options).stream(request, new AbortController().signal);
  const deltas: string[] = [];
  for (;;) {
    const r = await gen.next();
    if (r.done) return { finish: r.value, deltas };
    if (r.value.type === "text_delta") deltas.push(r.value.text);
  }
}

async function failure(
  options: MuseClientOptions,
  request: LlmRequest = REQUEST,
): Promise<unknown> {
  return run(options, request).then(
    () => {
      throw new Error("the turn finished instead of failing");
    },
    (err: unknown) => err,
  );
}

function methodsSent(sent: MuseOutboundMessage[]): string[] {
  return sent.flatMap((m) => ("method" in m ? [m.method] : []));
}

describe("MuseClient against recorded muse serve sessions", () => {
  it("returns_the_echo_providers_recorded_answer_as_the_turn_text", async () => {
    const { transport } = replay(loadRecording("echo-provider-turn.json"));

    const { finish } = await run({ transport });

    expect(finish.text).toBe("echo: Reply with the single word pong.");
    expect(finish.stopReason).toBe("end_turn");
  });

  it("streams_the_recorded_item_deltas_as_text_deltas", async () => {
    const { transport } = replay(loadRecording("echo-provider-turn.json"));

    const { deltas } = await run({ transport });

    expect(deltas).toEqual(["echo: Reply with the single word pong."]);
  });

  it("opens_the_session_with_the_recorded_handshake_order", async () => {
    const { transport, sent } = replay(loadRecording("echo-provider-turn.json"));

    await run({ transport });

    expect(methodsSent(sent)).toEqual(["initialize", "initialized", "session/start", "turn/start"]);
    expect(sent.every((m) => m.jsonrpc === "2.0")).toBe(true);
  });

  it("mints_a_uuidv7_command_id_for_every_command", async () => {
    const { transport, sent } = replay(loadRecording("echo-provider-turn.json"));

    await run({ transport });

    const commandIds = sent.flatMap((m) =>
      "params" in m && typeof m.params?.commandId === "string" ? [m.params.commandId] : [],
    );
    expect(commandIds).toHaveLength(2);
    for (const id of commandIds) expect(id).toMatch(UUID_V7);
  });

  it("passes_the_system_text_as_the_sessions_developer_prompt", async () => {
    const { transport, sent } = replay(loadRecording("echo-provider-turn.json"));

    await run({ transport });

    const start = sent.find((m) => "method" in m && m.method === "session/start");
    expect(start && "params" in start ? start.params : undefined).toMatchObject({
      modelId: "muse-spark-1.3",
      approvalMode: "denyUnmatched",
      config: { developerPrompt: "You are a terse test assistant." },
    });
  });

  it("sends_the_last_user_message_as_the_turn_input", async () => {
    const { transport, sent } = replay(loadRecording("echo-provider-turn.json"));

    await run({ transport });

    const turn = sent.find((m) => "method" in m && m.method === "turn/start");
    expect(turn && "params" in turn ? turn.params?.input : undefined).toEqual([
      { type: "text", text: "Reply with the single word pong." },
    ]);
  });

  it("fails_the_recorded_billing_402_turn_with_a_quota_error_quoting_meta", async () => {
    const { transport } = replay(loadRecording("meta-provider-turn-billing-402.json"));

    const err = await failure({ transport });

    expect(err).toBeInstanceOf(AgentRunError);
    expect((err as AgentRunError).code).toBe("quota_exceeded");
    expect((err as AgentRunError).provider).toBe("meta");
    expect((err as AgentRunError).message).toContain("Billing verification failed");
  });
});

describe("MuseClient fails fast on what Muse rejects", () => {
  it("rejects_the_turn_on_a_json_rpc_error_with_a_null_id_quoting_muse", async () => {
    const recorded = loadRecording("legacy-turn-message-rejected.json").exchange[1]?.message;
    const { transport } = scripted(() => [recorded ?? {}]);

    const err = await failure({ transport });

    expect(err).toBeInstanceOf(AgentRunError);
    expect((err as AgentRunError).code).toBe("invalid_request");
    expect((err as AgentRunError).message).toBe(
      "Muse rejected a request: missing or invalid jsonrpc member (JSON-RPC -32600, invalidRequest)",
    );
  });

  it("rejects_the_turn_on_a_json_rpc_error_answering_turn_start", async () => {
    const { transport } = hostWith((id) => [
      {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32020,
          data: { kind: "sessionNotFound", retryable: false, sessionId: SESSION_ID },
          message: `session ${SESSION_ID} not found`,
        },
      },
    ]);

    const err = await failure({ transport });

    expect((err as AgentRunError).message).toBe(
      `Muse rejected turn/start: session ${SESSION_ID} not found (JSON-RPC -32020, sessionNotFound)`,
    );
  });

  it("rejects_the_turn_on_a_reply_that_is_not_json", async () => {
    const { transport } = scripted(() => ["muse: something went wrong"]);

    const err = await failure({ transport });

    expect(err).toBeInstanceOf(AgentRunError);
    expect((err as AgentRunError).message).toBe(
      "Muse sent a reply that is not a JSON-RPC 2.0 message (not JSON): muse: something went wrong",
    );
  });

  it("rejects_the_turn_on_json_without_the_jsonrpc_member", async () => {
    const { transport } = scripted(() => [{ type: "text_delta", text: "hi" }]);

    const err = await failure({ transport });

    expect((err as AgentRunError).message).toContain('no "jsonrpc": "2.0" member');
  });

  it("fails_with_a_timeout_when_muse_never_answers", async () => {
    const { transport } = scripted(() => []);

    const err = await failure({ transport, turnTimeoutMs: 30 });

    expect(err).toBeInstanceOf(AgentRunError);
    expect((err as AgentRunError).code).toBe("timeout");
    expect((err as AgentRunError).message).toBe("Muse did not finish the turn within 30 ms.");
  });

  it("raises_a_typed_error_when_muse_needs_a_sign_in", async () => {
    const { transport } = hostWith((id) => [
      turnAck(id),
      turnCompleted({
        terminal: "failed",
        error: { kind: "authRequired", message: "no session", retryable: false },
      }),
    ]);

    const err = await failure({ transport });

    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).code).toBe("muse_not_signed_in");
  });

  it("reports_a_cancelled_turn_as_aborted", async () => {
    const { transport } = hostWith((id) => [turnAck(id), turnCompleted({ terminal: "cancelled" })]);

    const err = await failure({ transport });

    expect((err as AgentRunError).code).toBe("aborted");
  });

  it("raises_a_typed_error_when_muse_is_not_installed", async () => {
    const err = await failure({
      transport: {
        open: async () => {
          throw new ConfigurationError("x", { code: "muse_not_installed" });
        },
      },
    });

    expect((err as ConfigurationError).code).toBe("muse_not_installed");
  });
});

describe("MuseClient tool approvals", () => {
  const APPROVAL = {
    approvalId: "appr-1",
    sessionId: SESSION_ID,
    turnId: TURN_ID,
    toolName: "bash",
    rawArgs: '{"command":"ls"}',
    currentRequirementId: { sourceIndex: 0 },
    availableChoices: [
      { choiceId: "allow-once", decision: "approved", label: "Allow once", scope: "once" },
      { choiceId: "reject", decision: "denied", label: "Reject", scope: "once" },
    ],
  };

  function approvingHost() {
    return hostWith((id) => [
      turnAck(id),
      { jsonrpc: "2.0", id: 900, method: "approval/request", params: APPROVAL },
      turnCompleted(),
    ]);
  }

  it("asks_the_caller_with_the_tool_name_and_parsed_arguments", async () => {
    const { transport } = approvingHost();
    const seen: unknown[] = [];

    await run({
      transport,
      onApproval: (r) => {
        seen.push(r);
        return true;
      },
    });

    expect(seen).toEqual([{ id: "appr-1", tool: "bash", input: { command: "ls" } }]);
  });

  it("acknowledges_the_approval_request_with_an_empty_receipt", async () => {
    const { transport, sent } = approvingHost();

    await run({ transport, onApproval: () => true });

    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 900, result: {} });
  });

  it("sends_the_approved_choice_muse_offered", async () => {
    const { transport, sent } = approvingHost();

    await run({ transport, onApproval: () => true });

    const decide = sent.find((m) => "method" in m && m.method === "approval/decide");
    expect(decide && "params" in decide ? decide.params : undefined).toMatchObject({
      approvalId: "appr-1",
      choiceId: "allow-once",
      requirementId: { sourceIndex: 0 },
      sessionId: SESSION_ID,
    });
  });

  it("sends_the_denied_choice_when_no_callback_is_given", async () => {
    const { transport, sent } = approvingHost();

    await run({ transport });

    const decide = sent.find((m) => "method" in m && m.method === "approval/decide");
    expect(decide && "params" in decide ? decide.params?.choiceId : undefined).toBe("reject");
  });

  it("starts_the_session_in_prompt_mode_when_a_callback_is_given", async () => {
    const { transport, sent } = approvingHost();

    await run({ transport, onApproval: () => true });

    const start = sent.find((m) => "method" in m && m.method === "session/start");
    expect(start && "params" in start ? start.params?.approvalMode : undefined).toBe(
      "promptUnmatched",
    );
  });
});

describe("museCommandId", () => {
  it("encodes_the_timestamp_in_a_version_7_uuid", () => {
    const id = museCommandId(0x0123456789ab);

    expect(id).toMatch(UUID_V7);
    expect(id.startsWith("01234567-89ab-7")).toBe(true);
  });
});

describe("resolveMuseBinary and the stdio transport", () => {
  const dir = mkdtempSync(join(tmpdir(), "muse-bin-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function script(name: string, body: string, mode = 0o755): string {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, mode);
    return path;
  }

  it("finds an executable on an absolute PATH entry", () => {
    const path = script("muse-a", "exit 0");
    expect(resolveMuseBinary("muse-a", `relative:${dir}`)).toBe(path);
  });

  it("ignores relative, empty, missing and non-executable candidates", () => {
    script("muse-noexec", "exit 0", 0o644);
    expect(resolveMuseBinary("muse-noexec", `${dir}`)).toBeUndefined();
    expect(resolveMuseBinary("muse-a", `.::relative`)).toBeUndefined();
    expect(resolveMuseBinary("muse-a", undefined)).toBeUndefined();
    expect(resolveMuseBinary(dir, "")).toBeUndefined();
  });

  it("accepts an absolute command", () => {
    const path = script("muse-abs", "exit 0");
    expect(resolveMuseBinary(path, "")).toBe(path);
    expect(resolveMuseBinary(join(dir, "nope"), "")).toBeUndefined();
  });

  it("the default transport reports a missing binary", async () => {
    const err = await createStdioMuseTransport("muse-does-not-exist-976")
      .open(new AbortController().signal)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigurationError);
    expect((err as ConfigurationError).code).toBe("muse_not_installed");
  });

  it("fails_at_once_when_a_live_host_answers_with_the_recorded_jsonrpc_rejection", async () => {
    // The child stays alive after rejecting, as `muse serve` does: a client that ignores the
    // rejection waits on it until something else kills the turn.
    const rejection = JSON.stringify(
      loadRecording("legacy-turn-message-rejected.json").exchange[1]?.message,
    );
    const bin = script("muse-rejects", `read line\necho '${rejection}'\nsleep 30`);

    const err = await failure({ transport: createStdioMuseTransport(bin) });

    expect((err as AgentRunError).message).toContain("missing or invalid jsonrpc member");
  });

  it("passes_no_session_log_to_muse_serve", async () => {
    const bin = script(
      "muse-args",
      `read line\necho "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"error\\":{\\"code\\":-32602,\\"message\\":\\"args: $*\\"}}"`,
    );

    const err = await failure({ transport: createStdioMuseTransport(bin, ["--provider", "echo"]) });

    expect((err as AgentRunError).message).toContain(
      "args: serve --no-session-log --provider echo",
    );
  });

  it("fails when the child exits before the turn ends", async () => {
    const bin = script("muse-quit", "exit 0");
    const err = await failure({ transport: createStdioMuseTransport(bin) });
    expect((err as { code?: string }).code).toBe("provider_unreachable");
  });

  it("turns an EPIPE on stdin into the typed error without an unhandled error", async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", onUncaught);
    fakeSpawn.enabled = true;
    try {
      const bin = script("muse-epipe", "exit 0");
      const err = await failure({ transport: createStdioMuseTransport(bin) });
      await new Promise((r) => setTimeout(r, 10));
      expect((err as { code?: string }).code).toBe("provider_unreachable");
      expect(uncaught).toEqual([]);
    } finally {
      fakeSpawn.enabled = false;
      process.off("uncaughtException", onUncaught);
    }
  });

  it("fails with the typed error, without writing, when stdin is no longer writable", async () => {
    const write = vi.fn();
    fakeSpawn.enabled = true;
    fakeSpawn.writable = false;
    fakeSpawn.write = write;
    try {
      const bin = script("muse-closed", "exit 0");
      const err = await failure({ transport: createStdioMuseTransport(bin) });
      expect((err as { code?: string }).code).toBe("provider_unreachable");
      expect(write).not.toHaveBeenCalled();
    } finally {
      fakeSpawn.enabled = false;
      fakeSpawn.writable = true;
      fakeSpawn.write = undefined;
    }
  });

  it("fails with the typed error when stdin emits an error on its own", async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on("uncaughtException", onUncaught);
    fakeSpawn.enabled = true;
    fakeSpawn.writable = true;
    fakeSpawn.errorOnSpawn = true;
    fakeSpawn.write = () => {};
    try {
      const bin = script("muse-stdin-error", "exit 0");
      const err = await failure({ transport: createStdioMuseTransport(bin) });
      await new Promise((r) => setTimeout(r, 10));
      expect((err as { code?: string }).code).toBe("provider_unreachable");
      expect(uncaught).toEqual([]);
    } finally {
      fakeSpawn.enabled = false;
      fakeSpawn.errorOnSpawn = false;
      fakeSpawn.write = undefined;
      process.off("uncaughtException", onUncaught);
    }
  });
});
