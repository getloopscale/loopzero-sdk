/**
 * getloopscale/loopzero-sdk#180 — an effort the model does not offer.
 *
 * The efforts a Responses model accepts change with the model and with the provider's catalog: the
 * ChatGPT backend refuses `minimal` on `gpt-5.6-luna` and accepts `none`, `low`, `medium`, `high`,
 * `xhigh` and `max`. A fixed list in the SDK or in a product goes stale, but the refusal itself
 * names what the model offers, so the transport reads it and moves to the nearest offered effort.
 *
 * Internal module, not part of the public API.
 */

import { diag } from "../diagnostics.js";
import type { LlmRequest } from "./types.js";

/** The efforts in increasing order of reasoning. An effort outside it is never substituted. */
const EFFORT_SCALE: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const OFFERED_INTRO = "Supported values are:";

interface ProviderErrorBody {
  error?: { param?: unknown; code?: unknown; message?: unknown };
}

/**
 * The efforts a refusal of `reasoning.effort` lists, in its order, or `undefined` when `body` is not
 * such a refusal (another field, another code, or a message that names no values).
 */
export function offeredEfforts(body: unknown): string[] | undefined {
  const error = (body as ProviderErrorBody | undefined)?.error;
  if (error?.param !== "reasoning.effort" || error.code !== "unsupported_value") return undefined;
  if (typeof error.message !== "string") return undefined;
  const at = error.message.indexOf(OFFERED_INTRO);
  if (at < 0) return undefined;
  const offered = [...error.message.slice(at + OFFERED_INTRO.length).matchAll(/'([^']+)'/g)].map(
    (match) => match[1] as string,
  );
  return offered.length > 0 ? offered : undefined;
}

/**
 * The offered effort closest to `requested` on the scale `none` to `max`, the higher one on a tie,
 * so a request never gets less reasoning than the nearest step below it would give. `undefined`
 * when `requested` is not on the scale or nothing offered is.
 */
export function nearestEffort(requested: string, offered: readonly string[]): string | undefined {
  const target = EFFORT_SCALE.indexOf(requested);
  if (target < 0) return undefined;
  let best: { effort: string; distance: number; rank: number } | undefined;
  for (const effort of offered) {
    const rank = EFFORT_SCALE.indexOf(effort);
    if (rank < 0 || effort === requested) continue;
    const distance = Math.abs(rank - target);
    if (
      best === undefined ||
      distance < best.distance ||
      (distance === best.distance && rank > best.rank)
    ) {
      best = { effort, distance, rank };
    }
  }
  return best?.effort;
}

/** The body of a non-2xx response: parsed JSON, or the raw text when it is not JSON. */
export async function readErrorBody(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * The efforts one client sends in place of efforts its models refused, keyed by model and
 * requested effort, so only the first round of a client pays for a refusal.
 */
export class EffortSubstitutes {
  readonly #byRequest = new Map<string, string>();

  /** @param clientName names the client in the diagnostic written when an effort is replaced. */
  constructor(private readonly clientName: () => string) {}

  /**
   * Post `request` with any effort already substituted. When the provider refuses the effort and
   * lists the ones the model offers, post once more with the nearest one and keep that choice.
   * A refusal that offers nothing usable throws `refuse`'s error; any other non-2xx response is
   * returned as it came, for the caller to map.
   */
  async post(
    request: LlmRequest,
    post: (sent: LlmRequest) => Promise<Response>,
    refuse: (response: Response, body: unknown) => Error,
  ): Promise<Response> {
    const sent = this.#substituted(request);
    const response = await post(sent);
    const effort = sent.reasoning?.effort;
    if (response.ok || response.status !== 400 || effort === undefined) return response;
    const body = await readErrorBody(response);
    const offered = offeredEfforts(body);
    const substitute = offered === undefined ? undefined : nearestEffort(effort, offered);
    if (substitute === undefined) throw refuse(response, body);
    this.#byRequest.set(`${sent.model}\u0000${effort}`, substitute);
    diag(
      `[loopzero-sdk] ${this.clientName()}: ${sent.model} does not offer reasoning effort "${effort}"; using "${substitute}"\n`,
    );
    return await post({ ...sent, reasoning: { effort: substitute } });
  }

  #substituted(request: LlmRequest): LlmRequest {
    const effort = request.reasoning?.effort;
    if (effort === undefined) return request;
    const substitute = this.#byRequest.get(`${request.model}\u0000${effort}`);
    return substitute === undefined ? request : { ...request, reasoning: { effort: substitute } };
  }
}
