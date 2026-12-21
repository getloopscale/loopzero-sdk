/**
 * The eval workflow's ChatGPT login step (`.github/actions/chatgpt-login`). A job must never hold the
 * refresh token: it is single use, so a job that renewed would leave the renewer and the secret with
 * a dead copy.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirRobustSync } from "./helpers/temp-workspace.js";
import { JOB_MIN_LEFT_MS, loginForJob } from "./integration/real-llm/_helpers/chatgpt-login.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const dirs: string[] = [];

function loginDir(expires: number): string {
  const dir = mkdtempSync(join(tmpdir(), "ci-chatgpt-login-"));
  dirs.push(dir);
  const login = {
    type: "oauth",
    provider: "openai",
    access: "access-placeholder",
    refresh: "refresh-placeholder",
    expires,
    account_id: "account-placeholder",
  };
  // The SDK refuses a credential file other users can read; the action writes it under umask 077.
  writeFileSync(join(dir, "auth.json"), JSON.stringify(login), { mode: 0o600 });
  return dir;
}

const stored = (dir: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) as Record<string, unknown>;

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDirRobustSync(dir);
});

describe("the login a CI job gets", () => {
  it("test_keeps_the_access_token_and_account_without_the_refresh_token", () => {
    const dir = loginDir(NOW + 5 * DAY_MS);

    loginForJob(dir, NOW);

    expect(stored(dir)).toMatchObject({
      access: "access-placeholder",
      account_id: "account-placeholder",
      expires: NOW + 5 * DAY_MS,
    });
    expect(stored(dir)).not.toHaveProperty("refresh");
  });

  it("test_refuses_a_login_that_ends_within_a_day", () => {
    const dir = loginDir(NOW + JOB_MIN_LEFT_MS - 1);

    expect(() => loginForJob(dir, NOW)).toThrow(/ends in 24\.0 h.*has not run/);
    expect(stored(dir)).toHaveProperty("refresh", "refresh-placeholder");
  });

  it("test_refuses_a_directory_with_no_login", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-chatgpt-login-"));
    dirs.push(dir);

    expect(() => loginForJob(dir, NOW)).toThrow(/no ChatGPT login is stored/);
  });
});
