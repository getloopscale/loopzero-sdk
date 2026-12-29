/**
 * The writes a durable turn makes while it runs, so a process that dies mid-turn leaves every step it
 * finished in the session, and the calls it was running unanswered at the tail.
 *
 * Internal module, not part of the public API.
 */

import type { ConversationTurn } from "../../types/conversation.js";
import type { ToolCallDecision } from "../../types/run.js";
import type { SessionStore } from "../../types/session-store.js";
import type { LoopTurnCheckpoint } from "../agent-loop/types.js";
import { diag } from "../diagnostics.js";
import type { LlmToolCallPart } from "../llm/types.js";
import { checkpointTurnToTranscript } from "../session/agent-session.js";
import type { PersistTurnInput, TranscriptLocation } from "../session/agent-session-store.js";

/** What the end-of-turn write still has to add after the checkpoints. */
export interface TurnRemainder {
  readonly conversation: readonly ConversationTurn[];
  /** The user message is on disk already: the end-of-turn write leaves it out. */
  readonly userWritten: boolean;
  readonly toolUsesWritten: ReadonlySet<string>;
}

export class TurnCheckpoint implements LoopTurnCheckpoint {
  #turnsWritten = 0;
  #userWritten: boolean;
  readonly #toolUsesWritten = new Set<string>();

  constructor(
    private readonly target: {
      store: SessionStore;
      loc: TranscriptLocation;
      sessionId: string;
      userText: string;
      userSentAt: Date;
      /** `SendOptions.origin`, recorded on the user record. */
      origin?: import("../../types/run.js").MessageOrigin | undefined;
      /** The turn answers deferred calls or continues an interrupted one: it has no user message. */
      resumed: boolean;
    },
  ) {
    this.#userWritten = target.resumed;
  }

  /** Write the user message before the model is asked anything. */
  start(): Promise<void> {
    return this.#write([], []);
  }

  decided(toolDecisions: readonly ToolCallDecision[]): Promise<void> {
    return toolDecisions.length === 0 ? Promise.resolve() : this.#write([], [], toolDecisions);
  }

  toolsStarting(
    conversation: readonly ConversationTurn[],
    calls: readonly LlmToolCallPart[],
  ): Promise<void> {
    return this.#write(conversation, calls);
  }

  stepDone(conversation: readonly ConversationTurn[]): Promise<void> {
    return this.#write(conversation, []);
  }

  remainder(conversation: readonly ConversationTurn[]): TurnRemainder {
    return {
      conversation: conversation.slice(this.#turnsWritten),
      userWritten: this.#userWritten,
      toolUsesWritten: this.#toolUsesWritten,
    };
  }

  async #write(
    conversation: readonly ConversationTurn[],
    calls: readonly LlmToolCallPart[],
    toolDecisions: readonly ToolCallDecision[] = [],
  ): Promise<void> {
    const turnsWritten = conversation.length;
    const turn: PersistTurnInput = {
      userText: this.target.userText,
      userSentAt: this.target.userSentAt,
      ...(this.target.origin !== undefined ? { origin: this.target.origin } : {}),
      ...(this.#userWritten ? { resumed: true } : {}),
      conversation: conversation.slice(this.#turnsWritten),
      toolUsesWritten: this.#toolUsesWritten,
      toolDecisions,
      startingToolCalls: calls.map((c) => ({ id: c.id, name: c.name, input: c.input })),
    };
    try {
      await checkpointTurnToTranscript(
        this.target.store,
        this.target.loc,
        this.target.sessionId,
        turn,
      );
    } catch (err) {
      // The turn goes on: the end-of-turn write retries what this one missed, and only a process
      // that dies before then loses it.
      diag(
        `[loopzero-sdk] turn checkpoint failed (${this.target.loc.agentId}): ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return;
    }
    this.#userWritten = true;
    this.#turnsWritten = Math.max(this.#turnsWritten, turnsWritten);
    for (const c of calls) this.#toolUsesWritten.add(c.id);
  }
}
