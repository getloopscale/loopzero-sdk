/**
 * Two processes that recover the same stopped turn race for it. The one that loses may find the
 * session already being written by the winner; that turn is not its to continue, and it is not a
 * failure either.
 */
import { describe, expect, it } from "vitest";
import { createInMemoryAgentRunLeases, recoverAgentRuns } from "../src/index.js";
import { SessionBusyError } from "../src/internal/persistence/session-writer.js";

describe("recoverAgentRuns", () => {
  it("reports nothing for a turn whose session another process is writing", async () => {
    const leases = createInMemoryAgentRunLeases();
    await leases.claim("agent-raced", "run-of-a-dead-process", 1);
    await new Promise((r) => setTimeout(r, 5));

    const recovered = await recoverAgentRuns({
      leases,
      open: () => {
        throw new SessionBusyError("/sessions/agent-raced.jsonl");
      },
    });

    expect(recovered).toEqual([]);
  });

  it("still reports a turn it could not open for another reason", async () => {
    const leases = createInMemoryAgentRunLeases();
    await leases.claim("agent-broken", "run-of-a-dead-process", 1);
    await new Promise((r) => setTimeout(r, 5));

    const recovered = await recoverAgentRuns({
      leases,
      open: () => {
        throw new Error("the tools of this agent are gone");
      },
    });

    expect(recovered).toEqual([
      {
        agentId: "agent-broken",
        runId: "run-of-a-dead-process",
        status: "failed",
        error: { message: "the tools of this agent are gone" },
      },
    ]);
  });
});
