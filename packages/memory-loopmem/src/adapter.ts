import {
  extractRawId,
  type MemoryAdapter,
  type MemoryAdapterCapabilities,
  MemoryAdapterError,
  type MemoryContext,
  type MemoryFact,
  type MemoryId,
  type MemoryTurnMessage,
  mkMemoryId,
} from "loopzero-sdk";

/** The `fetch` the adapter calls; injected in tests so nothing reaches a server. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Where the LoopMem server is and how to reach it.
 *
 * @public
 */
export interface LoopMemAdapterOptions {
  /** Where the LoopMem server answers, such as `http://127.0.0.1:8080`. */
  baseUrl: string;
  /** The server's `LOOPMEM_API_KEY`, sent as a bearer token. Leave out for a server with no key. */
  apiKey?: string;
  /** How long one request may take, in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Replaces the global `fetch`. */
  fetch?: FetchLike;
}

const ADAPTER_ID = "loopmem";
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The raw id `write` returns when LoopMem's extraction kept nothing of a turn. It names no
 * memory: `delete` refuses it as `invalid_input`.
 */
export const NOTHING_STORED = "nothing-stored";

const CAPS: MemoryAdapterCapabilities = {
  history: false,
  sessions: false,
  tenancy: false,
  reasoning: false,
  toolSchemas: false,
  prefetch: false,
};

/** One memory as LoopMem returns it from `/v1/remember` and `/v1/recall` (the fields read here). */
interface LoopMemItem {
  readonly id?: unknown;
  readonly text?: unknown;
  readonly score?: unknown;
  readonly createdAt?: unknown;
  readonly category?: unknown;
  readonly durability?: unknown;
}

function fail(
  message: string,
  code: ConstructorParameters<typeof MemoryAdapterError>[1]["code"],
  cause?: unknown,
): MemoryAdapterError {
  return new MemoryAdapterError(message, {
    adapterId: ADAPTER_ID,
    code,
    ...(cause === undefined ? {} : { cause }),
  });
}

/** The error code of an HTTP status LoopMem answered. */
function codeOf(status: number): ConstructorParameters<typeof MemoryAdapterError>[1]["code"] {
  if (status === 401 || status === 403) return "auth_failed";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 422) return "invalid_input";
  if (status >= 500) return "network";
  return "unknown";
}

/** A turn list as one text: `role: content` per line, blank turns left out. */
function textOf(content: string | MemoryTurnMessage[]): string {
  if (typeof content === "string") return content.trim();
  return content
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n");
}

function factOf(item: LoopMemItem): MemoryFact {
  const metadata = {
    ...(typeof item.category === "string" ? { category: item.category } : {}),
    ...(typeof item.durability === "string" ? { durability: item.durability } : {}),
  };
  return {
    id: mkMemoryId(ADAPTER_ID, String(item.id ?? "")),
    content: String(item.text ?? ""),
    ...(typeof item.score === "number" ? { score: item.score } : {}),
    ...(typeof item.createdAt === "string" ? { createdAt: item.createdAt } : {}),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
  };
}

/** Talks to a LoopMem server over `/v1/remember`, `/v1/recall` and `/v1/forget`. */
export class LoopMemAdapter implements MemoryAdapter {
  readonly id = ADAPTER_ID;
  readonly capabilities = CAPS;
  readonly #base: string;
  readonly #opts: LoopMemAdapterOptions;

  constructor(opts: LoopMemAdapterOptions) {
    this.#opts = opts;
    this.#base = (opts.baseUrl ?? "").replace(/\/+$/, "");
  }

  isAvailable(): boolean {
    return this.#base.length > 0;
  }

  /**
   * A string is stored as it is (`infer: false`): the caller already holds a fact. A turn list goes
   * through LoopMem's extraction, which may keep several facts or none; the id is the first one's,
   * or {@link NOTHING_STORED}.
   */
  async write(content: string | MemoryTurnMessage[], ctx: MemoryContext): Promise<MemoryId> {
    const text = textOf(content);
    if (text.length === 0) throw fail("write: nothing to store", "invalid_input");
    const body = await this.#post("write", "/v1/remember", {
      userId: ctx.userId,
      text,
      infer: typeof content !== "string",
    });
    const first = (body as { items?: LoopMemItem[] }).items?.[0];
    return mkMemoryId(ADAPTER_ID, typeof first?.id === "string" ? first.id : NOTHING_STORED);
  }

  async recall(query: string, ctx: MemoryContext, k = 10): Promise<MemoryFact[]> {
    if (k <= 0 || query.trim().length === 0) return [];
    const body = await this.#post("recall", "/v1/recall", {
      userId: ctx.userId,
      query,
      topK: Math.min(Math.floor(k), 100),
    });
    return ((body as { results?: LoopMemItem[] }).results ?? []).map(factOf);
  }

  async delete(id: MemoryId): Promise<void> {
    const memoryId = extractRawId(id, ADAPTER_ID);
    if (memoryId === NOTHING_STORED) throw fail("delete: this id names no memory", "invalid_input");
    await this.#post("delete", "/v1/forget", { memoryId });
  }

  async #post(operation: string, path: string, payload: unknown): Promise<unknown> {
    const send = this.#opts.fetch ?? (fetch as FetchLike);
    let response: Response;
    try {
      response = await send(`${this.#base}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.#opts.apiKey === undefined || this.#opts.apiKey === ""
            ? {}
            : { authorization: `Bearer ${this.#opts.apiKey}` }),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.#opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (cause) {
      const name = cause instanceof Error ? cause.name : "unknown";
      throw fail(`${operation}: the request to LoopMem failed (${name})`, "network", cause);
    }
    if (!response.ok) {
      const detail = await this.#detail(response);
      throw fail(
        `${operation}: LoopMem answered ${response.status}${detail}`,
        codeOf(response.status),
      );
    }
    // `/v1/forget` answers 204 with no body.
    if (response.status === 204) return undefined;
    try {
      return (await response.json()) as unknown;
    } catch (cause) {
      throw fail(
        `${operation}: LoopMem answered ${response.status} with no JSON`,
        "unknown",
        cause,
      );
    }
  }

  /** ` (CODE: message)` from LoopMem's error body, or an empty string when it has none. */
  async #detail(response: Response): Promise<string> {
    try {
      const body = (await response.json()) as { code?: unknown; message?: unknown };
      if (typeof body.code !== "string") return "";
      return ` (${body.code}${typeof body.message === "string" ? `: ${body.message}` : ""})`;
    } catch {
      return "";
    }
  }
}
