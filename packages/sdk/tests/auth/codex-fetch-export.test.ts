/**
 * `codexFetch` and the Codex base URL are reachable from `loopzero-sdk/auth`.
 *
 * An app signed in with the ChatGPT subscription needs both to call the Codex backend with a tool
 * the agent runner does not expose (`web_search`). Before they were exported, the only way was to
 * copy the SDK's OAuth constants into the app, and a copy drifts.
 *
 * The built-entry cases read `dist/`, because the published `.d.ts` is what a consumer type-checks
 * against: the source module carries the internal-visibility tag, and `stripInternal` can drop a
 * re-export whose declaration it reaches.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import * as authBarrel from "../../src/auth/index.js";
import { OPENAI_CHATGPT } from "../../src/internal/providers/builtin/openai-chatgpt.js";

const DIST_AUTH = join(process.cwd(), "dist", "auth");

describe("loopzero-sdk/auth exports the Codex request signer", () => {
  it("exports_codexFetch_and_the_codex_base_url_from_the_auth_barrel", () => {
    const barrel = authBarrel as Record<string, unknown>;
    expect(typeof barrel.codexFetch).toBe("function");
    expect(barrel.CHATGPT_CODEX_BASE_URL).toBe("https://chatgpt.com/backend-api/codex");
  });

  it("the_base_url_constant_is_the_one_the_provider_profile_routes_to", () => {
    expect((authBarrel as Record<string, unknown>).CHATGPT_CODEX_BASE_URL).toBe(
      OPENAI_CHATGPT.baseUrl,
    );
  });

  it("the_built_auth_entry_exports_both_at_runtime_and_declares_both", async (ctx) => {
    const js = join(DIST_AUTH, "index.js");
    const dts = join(DIST_AUTH, "index.d.ts");
    if (!existsSync(js) || !existsSync(dts)) {
      ctx.skip("dist/auth absent: run `pnpm build` before this case can verify anything");
      return;
    }
    const built = (await import(pathToFileURL(js).href)) as Record<string, unknown>;
    expect(typeof built.codexFetch).toBe("function");
    expect(built.CHATGPT_CODEX_BASE_URL).toBe("https://chatgpt.com/backend-api/codex");

    const declared = readFileSync(dts, "utf8");
    expect(declared).toMatch(/\bcodexFetch\b/);
    expect(declared).toMatch(/\bCHATGPT_CODEX_BASE_URL\b/);
  });
});
