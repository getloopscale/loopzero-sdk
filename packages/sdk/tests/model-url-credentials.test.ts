/**
 * getloopscale/loopzero-sdk#237: a model `url` with embedded credentials (userinfo before `@`)
 * cannot be sent by Node's `fetch` and previously failed every turn with `transport_failure`
 * echoing the password in clear text.
 *
 * `ModelSelection.url` credentials must be refused at the selection boundary (`Agent.create`,
 * `send` overrides) with a typed `ConfigurationError` that does not echo the credentials, and any
 * URL userinfo that still reaches a transport failure (for example via a base-URL environment
 * variable) must be redacted from `RunResult.error.message`.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigurationError } from "../src/errors.js";
import { Agent } from "../src/index.js";
import { type FakeModelServer, startFakeModelServer } from "../src/testing/index.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

const SECRET_PASSWORD = "p9-secret-url-password";
const SECRET_USER = "u9-secret-user";

let home = "";
let cwd = "";
let server: FakeModelServer | undefined;
const savedLmStudioHost = process.env.LMSTUDIO_HOST;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lz-url-creds-home-"));
  cwd = mkdtempSync(join(tmpdir(), "lz-url-creds-cwd-"));
  process.env.LOOPZERO_HOME = home;
  delete process.env.LMSTUDIO_HOST;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  delete process.env.LOOPZERO_HOME;
  if (savedLmStudioHost === undefined) {
    delete process.env.LMSTUDIO_HOST;
  } else {
    process.env.LMSTUDIO_HOST = savedLmStudioHost;
  }
  await removeTempDirRobust(home);
  await removeTempDirRobust(cwd);
});

describe("model url credentials (#237)", () => {
  it("rejects a model url with username and password at Agent.create without echoing credentials", async () => {
    server = await startFakeModelServer({ reply: "ok" });
    const credentialedUrl = server.url.replace(
      "http://",
      `http://${SECRET_USER}:${SECRET_PASSWORD}@`,
    );

    let caught: unknown;
    try {
      await Agent.create({
        model: { id: "lmstudio/fake-model", url: credentialedUrl },
        local: { cwd },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConfigurationError);
    expect((caught as ConfigurationError).code).toBe("invalid_model_url");
    expect((caught as Error).message).toContain("model.url");
    expect((caught as Error).message).toContain("apiKey");
    expect((caught as Error).message).not.toContain(SECRET_PASSWORD);
    expect((caught as Error).message).not.toContain(SECRET_USER);
    expect(server.requests).toHaveLength(0);
  });

  it.each([
    ["username-only", `http://${SECRET_USER}@127.0.0.1:1234`, SECRET_USER],
    ["password-only", `http://:${SECRET_PASSWORD}@127.0.0.1:1234`, SECRET_PASSWORD],
  ])("rejects %s userinfo in model.url without echoing the credential", async (_label, url, secret) => {
    let caught: unknown;
    try {
      await Agent.create({
        model: { id: "lmstudio/fake-model", url },
        local: { cwd },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConfigurationError);
    expect((caught as ConfigurationError).code).toBe("invalid_model_url");
    expect((caught as Error).message).not.toContain(secret);
  });

  it("rejects a model url with credentials in a send override before any request leaves", async () => {
    server = await startFakeModelServer({ reply: "ok" });
    const agent = await Agent.create({
      model: { id: "lmstudio/fake-model", url: server.url },
      local: { cwd },
    });
    const credentialedUrl = server.url.replace(
      "http://",
      `http://${SECRET_USER}:${SECRET_PASSWORD}@`,
    );

    try {
      let caught: unknown;
      try {
        await agent.send("hi", {
          model: { id: "lmstudio/fake-model", url: credentialedUrl },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ConfigurationError);
      expect((caught as ConfigurationError).code).toBe("invalid_model_url");
      expect((caught as Error).message).not.toContain(SECRET_PASSWORD);
      expect(server.requests).toHaveLength(0);
    } finally {
      await agent.dispose();
    }
  });

  it("accepts a clean model url including an @ sign in its path", async () => {
    server = await startFakeModelServer({ reply: "ok" });
    const agent = await Agent.create({
      model: { id: "lmstudio/fake-model", url: `${server.url}/@proxy` },
      local: { cwd },
    });

    try {
      expect(agent.model).toMatchObject({
        id: "lmstudio/fake-model",
        url: `${server.url}/@proxy`,
      });
    } finally {
      await agent.dispose();
    }
  });

  it("redacts URL credentials in transport failure messages when supplied via base-url env var", async () => {
    server = await startFakeModelServer({ reply: "ok" });
    process.env.LMSTUDIO_HOST = server.url.replace(
      "http://",
      `http://${SECRET_USER}:${SECRET_PASSWORD}@`,
    );
    const agent = await Agent.create({
      model: { id: "lmstudio/fake-model" },
      local: { cwd },
    });

    try {
      const result = await (await agent.send("hi")).wait();

      expect(result.status).toBe("error");
      expect(result.error?.code).toBe("transport_failure");
      expect(result.error?.message).not.toContain(SECRET_PASSWORD);
      expect(result.error?.message).not.toContain(SECRET_USER);
      expect(result.error?.message).toContain("://***@127.0.0.1:");
      expect(server.requests).toHaveLength(0);
    } finally {
      await agent.dispose();
    }
  });
});
