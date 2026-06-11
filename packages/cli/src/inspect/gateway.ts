/**
 * Gateway adapter discovery for `loopzero inspect` (T3.1).
 *
 * Unlike LLM providers (registry-based) and embedding adapters (single
 * catalog), gateway adapters live in separate workspace packages
 * (`@getloopscale/loopzero-gateway-telegram`, `@getloopscale/loopzero-gateway-discord`). We detect
 * presence by attempting to resolve the package; absent = not installed.
 *
 * @internal
 */

import { createRequire } from "node:module";

interface GatewayInfo {
  readonly name: string;
  readonly packageName: string;
  readonly installed: boolean;
}

const KNOWN_GATEWAYS = [
  { name: "telegram", packageName: "@getloopscale/loopzero-gateway-telegram" },
  { name: "discord", packageName: "@getloopscale/loopzero-gateway-discord" },
] as const;

export function listGatewayAdapters(): GatewayInfo[] {
  const require = createRequire(import.meta.url);
  return KNOWN_GATEWAYS.map((g) => {
    let installed = false;
    try {
      require.resolve(g.packageName);
      installed = true;
    } catch {
      installed = false;
    }
    return { name: g.name, packageName: g.packageName, installed };
  });
}
