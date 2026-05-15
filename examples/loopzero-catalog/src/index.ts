import { LoopZero } from "@getloopscale/sdk";

/**
 * `LoopZero` namespace catalog. Three reads:
 *   - `LoopZero.me()`              → API key + user identity
 *   - `LoopZero.models.list()`    → available models + parameters
 *   - `LoopZero.repositories.list()` → connected SCM repos
 *   - `LoopZero.providers.list()` → provider catalog with capabilities
 *
 * Routes to:
 *   - Real HTTP when `LOOPZERO_API_BASE_URL` is set (production / staging).
 *   - Deterministic fixture data when the API key starts with `loopzero_test_`
 *     and no base URL is configured.
 *
 * This example uses fixture mode so it runs everywhere — the PaaS
 * isn't deployed yet. When PaaS goes GA, swap the fixture key for
 * a real `LOOPZERO_API_KEY` + `LOOPZERO_API_BASE_URL` to hit the live
 * catalog.
 */

async function main(): Promise<void> {
  const me = await LoopZero.me({ apiKey: process.env.LOOPZERO_API_KEY });
  console.log(`me.apiKeyName: ${me.apiKeyName}`);
  console.log(`me.userEmail:  ${me.userEmail}`);

  const models = await LoopZero.models.list({ apiKey: process.env.LOOPZERO_API_KEY });
  console.log(`\nmodels (${models.length}):`);
  for (const m of models) {
    const variants = (m.variants ?? []).map((v) => v.displayName).join(", ");
    console.log(`  - ${m.id} (${m.displayName}) variants: ${variants || "(none)"}`);
  }

  const repos = await LoopZero.repositories.list({ apiKey: process.env.LOOPZERO_API_KEY });
  console.log(`\nrepos (${repos.length}):`);
  for (const r of repos) console.log(`  - ${r.url}`);

  const providers = await LoopZero.providers.list({ apiKey: process.env.LOOPZERO_API_KEY });
  console.log(`\nproviders (${providers.length}):`);
  for (const p of providers) {
    console.log(`  - ${p.name} (${p.displayName}) available=${p.isAvailable} caps=${p.capabilities.join(",")}`);
  }
}

main().catch((cause) => {
  console.error("loopzero-catalog failed:", cause);
  process.exit(1);
});
