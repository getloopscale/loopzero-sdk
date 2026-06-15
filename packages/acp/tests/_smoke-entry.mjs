import { Agent } from "@getloopscale/loopzero-sdk";

export default async (sessionId) => {
  return Agent.create({
    apiKey: "loopzero_test_acp_smoke",
    model: { id: "openai/gpt-4o-mini" },
    local: { cwd: "/tmp/acp-smoke-Wld8M7" },
    name: `acp-smoke-${sessionId}`,
  });
};
