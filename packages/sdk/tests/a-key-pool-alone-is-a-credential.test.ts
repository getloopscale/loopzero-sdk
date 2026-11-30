/**
 * `providers.apiKeys` given without `apiKey` (getloopscale/loopzero-sdk#2).
 *
 * The validation refuses `apiKey` together with a pool, so a caller with two keys passes the pool
 * alone. `Agent.create` then answered "Missing API key", and a run that got past it went to the
 * fixture responder: both gates looked only at `apiKey` and `LOOPZERO_API_KEY`. The pool of the
 * model's provider is a credential, and the run must rotate through it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { API_KEY_ENV_VAR } from "../src/internal/env.js";
import { type LocalHttpServer, startLocalHttpServer } from "./helpers/local-http-server.js";

const REVOKED = "sk-test-revoked-0123456789abcdef0123456789";
const VALID = "sk-test-valid-0123456789abcdef0123456789abcd";

function completion(response: ServerResponse): void {
  const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
    `data: ${JSON.stringify({ id: "stub", object: "chat.completion.chunk", created: 0, model: "stub", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `${chunk({ role: "assistant", content: "pong" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
  );
}

describe("a key pool given without apiKey", () => {
  let cwd: string;
  let server: LocalHttpServer;
  const saved: Record<string, string | undefined> = {};

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "loopzero-pool-only-"));
    server = await startLocalHttpServer((request, response) => {
      if (request.headers.authorization === `Bearer ${VALID}`) completion(response);
      else
        response
          .writeHead(401, { "content-type": "application/json" })
          .end('{"error":{"message":"revoked"}}');
    });
    for (const name of [API_KEY_ENV_VAR, "OPENAI_API_KEY", "OPENAI_API_BASE_URL"]) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    process.env.OPENAI_API_BASE_URL = `${server.url}/v1`;
  });

  afterEach(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await server.close();
    await rm(cwd, { recursive: true, force: true });
  });

  it("a run reaches the provider and rotates past a revoked first key", async () => {
    const agent = await Agent.create({
      model: { id: "openai/gpt-4o-mini" },
      memory: { enabled: false },
      local: { cwd, sessionDir: join(cwd, "sessions") },
      providers: { routes: [], apiKeys: { openai: [REVOKED, VALID] } },
    });
    try {
      const outcome = await (await agent.send("ping")).wait();
      expect(outcome.status).toBe("finished");
      expect(outcome.result).toBe("pong");
      expect(server.requests.map((request) => request.headers.authorization)).toEqual([
        `Bearer ${REVOKED}`,
        `Bearer ${VALID}`,
      ]);
    } finally {
      await agent[Symbol.asyncDispose]();
    }
  });

  it("a pool for another provider is still no credential for this model", async () => {
    await expect(
      Agent.create({
        model: { id: "openai/gpt-4o-mini" },
        local: { cwd },
        providers: { routes: [], apiKeys: { anthropic: [VALID] } },
      }),
    ).rejects.toMatchObject({ name: "AuthenticationError", code: "missing_api_key" });
  });

  it("a pool of blank keys is still no credential", async () => {
    await expect(
      Agent.create({
        model: { id: "openai/gpt-4o-mini" },
        local: { cwd },
        providers: { routes: [], apiKeys: { openai: ["", ""] } },
      }),
    ).rejects.toMatchObject({ name: "AuthenticationError", code: "missing_api_key" });
  });
});
