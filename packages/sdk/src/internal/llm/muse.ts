/**
 * Muse Code provider (`meta/*`, getloopscale/loopzero-sdk#976).
 *
 * Drives `muse serve` over the Muse Session Protocol (MSP) v1: JSON-RPC 2.0, one message per line
 * on stdio. Muse owns the agent loop and the sandbox; the SDK caller keeps channels, approvals and
 * transcript. The wire shapes below follow the schema Muse Code 1.4.25 exports with
 * `muse schema generate-ts` and were checked against a recorded session
 * (`tests/fixtures/muse-serve-recordings-2026-12-01/`).
 *
 * One SDK turn is one MSP exchange: `initialize`, the `initialized` notification, `session/start`
 * (the system text as the session's developer prompt), `turn/start` (the last user message), then
 * the session's notifications until `turn/completed` names that turn. The host is started with
 * `--no-session-log`, so Muse keeps nothing on disk: the transcript is the caller's.
 *
 * Every JSON-RPC error and every line that is not a JSON-RPC message fails the turn at once with a
 * typed error quoting what Muse sent, and the whole exchange runs under a deadline. An earlier
 * client spoke a pre-1.4 line protocol that Muse 1.4.x rejects with `-32600`; it ignored the
 * rejection and waited forever (getloopscale/loopzero-sdk#4).
 *
 * Internal module, not part of the public API.
 */

import { AgentRunError } from "../../errors.js";
import { collapseSystemText, makeLlmFinish } from "./finish.js";
import {
  type ApprovalRequestParams,
  approvalInput,
  failedTurn,
  type InboundMessage,
  MUSE_PROVIDER,
  MuseConnection,
  type MuseItem,
  museCommandId,
  protocolViolation,
  type TurnCompletedParams,
} from "./muse-protocol.js";
import { createStdioMuseTransport, type MuseTransport } from "./muse-transport.js";
import { refuseUnsupportedServiceTier } from "./service-tier.js";
import type { LlmClient, LlmEvent, LlmFinish, LlmRequest } from "./types.js";

/** A tool-permission request raised by Muse mid-turn, in the shape the public `onApproval` takes. */
export interface MuseApprovalRequest {
  id: string;
  tool: string;
  input: Record<string, unknown>;
}

export interface MuseClientOptions {
  transport?: MuseTransport;
  /** Decides a Muse tool-permission request. Absent ⇒ the session denies every unmatched tool. */
  onApproval?: (request: MuseApprovalRequest) => boolean | Promise<boolean>;
  /** Deadline for one whole turn, handshake included. Default {@link DEFAULT_MUSE_TURN_TIMEOUT_MS}. */
  turnTimeoutMs?: number;
}

/**
 * A Muse turn runs Muse's own agent loop, tool calls included, so it gets minutes rather than the
 * seconds a single completion needs. Ten minutes bounds a host that stopped answering.
 */
export const DEFAULT_MUSE_TURN_TIMEOUT_MS = 10 * 60 * 1000;

const CLIENT_INFO = { name: "loopzero_sdk", title: "LoopZero SDK", version: "msp-1" } as const;

function lastUserText(request: LlmRequest): string {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const m = request.messages[i];
    if (m?.role !== "user") continue;
    return m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
  }
  return "";
}

/**
 * Folds the session's notifications into the turn's text and terminal. Only `agentMessage` items
 * carry the answer; a `commentary` message streams but stays out of the final text.
 */
class TurnFold {
  private readonly agentMessages = new Set<string>();
  private readonly finalAnswers: string[] = [];
  private streamed = "";

  constructor(
    private readonly sessionId: string,
    private readonly turnId: string,
  ) {}

  apply(message: InboundMessage): { delta?: string; finish?: LlmFinish } {
    const params = message.params ?? {};
    switch (message.method) {
      case "userInput/request":
        throw new AgentRunError(
          "Muse asked for user input, which the SDK declined at initialize (userInputDialogs: false).",
          { code: "server_error", provider: MUSE_PROVIDER, retriable: false },
        );
      case "item/started":
      case "item/completed":
        this.noteItem(message.method, params.item as MuseItem | undefined);
        return {};
      case "item/delta":
        return this.delta(params);
      case "turn/completed":
        return params.turnId === this.turnId
          ? { finish: this.finish(params as unknown as TurnCompletedParams) }
          : {};
      default:
        return {};
    }
  }

  private noteItem(method: string, item: MuseItem | undefined): void {
    if (item?.kind !== "agentMessage") return;
    this.agentMessages.add(item.itemId);
    if (method === "item/completed" && item.messagePhase !== "commentary") {
      this.finalAnswers.push(item.text ?? "");
    }
  }

  private delta(params: Record<string, unknown>): { delta?: string } {
    const field = (params.field as string | undefined) ?? "text";
    const delta = params.delta as string | undefined;
    if (field !== "text" || delta === undefined) return {};
    if (!this.agentMessages.has(params.itemId as string)) return {};
    this.streamed += delta;
    return { delta };
  }

  private finish(params: TurnCompletedParams): LlmFinish {
    if (params.terminal === "cancelled") {
      throw new AgentRunError(
        `Muse cancelled turn ${params.turnId} in session ${this.sessionId}.`,
        {
          code: "aborted",
          provider: MUSE_PROVIDER,
        },
      );
    }
    if (params.terminal !== "completed") throw failedTurn(params);
    return makeLlmFinish({
      stopReason: "end_turn",
      text: this.finalAnswers.length > 0 ? this.finalAnswers.join("\n\n") : this.streamed,
      toolCalls: [],
      inputTokens: params.usage?.inputTokens,
      outputTokens: params.usage?.outputTokens,
      reasoningTokens: params.usage?.reasoningTokens,
    });
  }
}

export class MuseClient implements LlmClient {
  readonly name = "meta";
  private readonly transport: MuseTransport;

  constructor(private readonly options: MuseClientOptions = {}) {
    this.transport = options.transport ?? createStdioMuseTransport();
  }

  async *stream(
    request: LlmRequest,
    signal: AbortSignal,
  ): AsyncGenerator<LlmEvent, LlmFinish, void> {
    refuseUnsupportedServiceTier(request, this.name);
    const session = await this.transport.open(signal);
    const conn = new MuseConnection(
      session,
      this.options.turnTimeoutMs ?? DEFAULT_MUSE_TURN_TIMEOUT_MS,
    );
    try {
      const { sessionId, turnId } = await this.startTurn(conn, request);
      const fold = new TurnFold(sessionId, turnId);
      for (;;) {
        const message = await conn.next();
        if (message.method === "approval/request") {
          await this.decideApproval(conn, message);
          continue;
        }
        const step = fold.apply(message);
        if (step.delta !== undefined) yield { type: "text_delta", text: step.delta };
        if (step.finish !== undefined) return step.finish;
      }
    } finally {
      conn.dispose();
      session.close();
    }
  }

  private async startTurn(
    conn: MuseConnection,
    request: LlmRequest,
  ): Promise<{ sessionId: string; turnId: string }> {
    await conn.request("initialize", {
      clientInfo: CLIENT_INFO,
      capabilities: { userInputDialogs: false },
    });
    conn.notify("initialized");
    const system = collapseSystemText(request.system);
    const started = await conn.request("session/start", {
      commandId: museCommandId(),
      modelId: request.model,
      workspaceRoot: process.cwd(),
      approvalMode: this.options.onApproval === undefined ? "denyUnmatched" : "promptUnmatched",
      ...(system.trim().length > 0 ? { config: { developerPrompt: system } } : {}),
    });
    const sessionId = (started.session as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof sessionId !== "string") {
      throw protocolViolation(
        JSON.stringify(started),
        "session/start answered without a sessionId",
      );
    }
    const ack = await conn.request("turn/start", {
      sessionId,
      commandId: museCommandId(),
      input: [{ type: "text", text: lastUserText(request) }],
    });
    if (typeof ack.turnId !== "string") {
      throw protocolViolation(JSON.stringify(ack), "turn/start answered without a turnId");
    }
    return { sessionId, turnId: ack.turnId };
  }

  /** Acknowledges the presentation, asks the caller, and sends the matching server-minted choice. */
  private async decideApproval(conn: MuseConnection, message: InboundMessage): Promise<void> {
    if (message.id === undefined || message.id === null) {
      throw protocolViolation(JSON.stringify(message), "approval/request carried no request id");
    }
    const approval = message.params as unknown as ApprovalRequestParams;
    conn.respond(message.id, {});
    const allow =
      this.options.onApproval === undefined
        ? false
        : await this.options.onApproval({
            id: approval.approvalId,
            tool: approval.toolName,
            input: approvalInput(approval.rawArgs),
          });
    const wanted = allow ? "approved" : "denied";
    const choice = approval.availableChoices.find((c) => c.decision === wanted);
    if (choice === undefined) {
      throw new AgentRunError(
        `Muse offered no "${wanted}" choice for approval ${approval.approvalId} (tool ${approval.toolName}); offered: ${approval.availableChoices.map((c) => c.decision).join(", ")}.`,
        { code: "server_error", provider: MUSE_PROVIDER, retriable: false },
      );
    }
    conn.send("approval/decide", {
      approvalId: approval.approvalId,
      choiceId: choice.choiceId,
      commandId: museCommandId(),
      requirementId: approval.currentRequirementId,
      sessionId: approval.sessionId,
    });
  }
}
