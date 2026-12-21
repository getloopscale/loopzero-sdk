/**
 * Writes the owner's ChatGPT login (the `CHATGPT_AUTH_JSON` organization secret) for one job,
 * without its refresh token.
 *
 *   pnpm exec tsx packages/sdk/tests/integration/real-llm/_helpers/chatgpt-login.ts for-job <dir>
 *
 * Run by `.github/actions/chatgpt-login`. It lives beside the real-LLM env helper so the SDK's
 * typecheck and tests cover it.
 *
 * `<dir>` holds `auth.json`, the file `loopzero auth login openai` writes under `LOOPZERO_AUTH_HOME`.
 * The refresh token is single use, and renewing it invalidates every other copy, so only the
 * scheduled renewer in getloopscale/loopzero (`chatgpt-ci-login.yml`) may hold it. A job here gets
 * the access token alone and can never renew; past its end it fails with
 * `oauth_refresh_token_missing`. The renewer renews when five days are left, so a login with less
 * than one day left means it stopped, and the job says so rather than failing on an opaque 401.
 *
 * Nothing here prints a token: only the expiry time.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { readStoredOAuth, writeCredential } from "../../../../src/auth/index.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A job refuses a login with less than this left: the renewer would have renewed it days ago. */
export const JOB_MIN_LEFT_MS = 1 * DAY_MS;

const RENEWER = "getloopscale/loopzero .github/workflows/chatgpt-ci-login.yml";

/** The store `loopzero auth login` writes, rooted at `dir` through `LOOPZERO_AUTH_HOME`. */
function storeAt(dir: string) {
  return {
    config: {
      home: dir,
      dirName: ".loopzero",
      fileName: "auth.json",
      homeEnvVar: "LOOPZERO_AUTH_HOME",
    },
    env: { LOOPZERO_AUTH_HOME: dir },
  };
}

/**
 * Rewrites the login in `dir` with the access token and account only, never the refresh token.
 * Throws when no login is stored there, or when its access token ends within `JOB_MIN_LEFT_MS`.
 */
export function loginForJob(dir: string, now: number): { expires: number } {
  const { config, env } = storeAt(dir);
  const stored = readStoredOAuth(config, env);
  if (stored === undefined) {
    throw new Error(`no ChatGPT login is stored at ${join(dir, "auth.json")}`);
  }
  if (stored.expires - now < JOB_MIN_LEFT_MS) {
    const hours = ((stored.expires - now) / 3_600_000).toFixed(1);
    throw new Error(
      `the ChatGPT login ends in ${hours} h; ${RENEWER} renews it when 5 days are left, so it has not run`,
    );
  }
  writeCredential(
    {
      type: "oauth",
      provider: stored.provider,
      access: stored.access,
      expires: stored.expires,
      ...(stored.account_id !== undefined ? { account_id: stored.account_id } : {}),
    },
    config,
    env,
  );
  return { expires: stored.expires };
}

function main(argv: readonly string[]): void {
  const [command, dir] = argv;
  if (command !== "for-job" || dir === undefined || argv.length !== 2) {
    throw new Error("usage: chatgpt-login.ts for-job <dir>");
  }
  const { expires } = loginForJob(dir, Date.now());
  console.log(
    `ChatGPT login ready for this job, without its refresh token; ends ${new Date(expires).toISOString()}`,
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`chatgpt-login: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
