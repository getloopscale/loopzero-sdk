import { describe, expect, it } from "vitest";

import { parseModelId } from "../../../src/internal/llm/model-identifier.js";
import { resolveProviderChain } from "../../../src/internal/llm/router.js";
import { getProviderProfile, registerBuiltins } from "../../../src/internal/providers/index.js";
import { hostWith, SESSION_ID, turnAck, turnCompleted } from "../../helpers/muse-host.js";

/** A host that answers the MSP handshake, raises one approval, streams "ok" and completes. */
function approvingHost() {
  return hostWith((id) => [
    turnAck(id),
    {
      jsonrpc: "2.0",
      id: 900,
      method: "approval/request",
      params: {
        approvalId: "a",
        sessionId: SESSION_ID,
        toolName: "bash",
        rawArgs: "{}",
        currentRequirementId: { sourceIndex: 0 },
        availableChoices: [
          { choiceId: "allow-once", decision: "approved" },
          { choiceId: "reject", decision: "denied" },
        ],
      },
    },
    {
      jsonrpc: "2.0",
      method: "item/started",
      params: { item: { itemId: "i1", kind: "agentMessage", text: "" } },
    },
    { jsonrpc: "2.0", method: "item/delta", params: { itemId: "i1", field: "text", delta: "ok" } },
    turnCompleted(),
  ]);
}

describe("meta provider", () => {
  it("parses meta/<model> and the muse/ alias to the meta provider", () => {
    expect(parseModelId("meta/muse-spark-1.3")).toEqual({
      provider: "meta",
      name: "muse-spark-1.3",
    });
    registerBuiltins();
    expect(getProviderProfile("meta")?.authType).toBe("none");
    expect(getProviderProfile("muse")?.name).toBe("meta");
  });

  it("falls_back_to_a_model_id_muse_lists", () => {
    // `muse serve` 1.4.25 answered `model/list` on 2026-12-01 with muse-wonder-1.0, muse-ember-1.0,
    // muse-spark-1.3, muse-spark-1.3-contributor, muse-spark-1.2 and muse-spark-1.2-contributor.
    registerBuiltins();
    expect(getProviderProfile("meta")?.fallbackModels).toEqual(["muse-spark-1.3"]);
  });

  it("the router builds a Muse client and hands approvals to the caller's callback", async () => {
    const { transport, sent } = approvingHost();
    const asked: string[] = [];
    const [client] = resolveProviderChain({
      primary: "meta",
      muse: {
        transport,
        onApproval: (r) => {
          asked.push(r.tool);
          return true;
        },
      },
    });
    expect(client?.name).toBe("meta");
    const gen = (client as NonNullable<typeof client>).stream(
      {
        model: "muse-spark-1.3",
        messages: [{ role: "user", content: [{ type: "text", text: "x" }] }],
      },
      new AbortController().signal,
    );
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    expect(r.value.text).toBe("ok");
    expect(asked).toEqual(["bash"]);
    const decide = sent.find((m) => "method" in m && m.method === "approval/decide");
    expect(decide && "params" in decide ? decide.params?.choiceId : undefined).toBe("allow-once");
  });
});
