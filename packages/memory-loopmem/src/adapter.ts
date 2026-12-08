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
  /**
   * Which id of the `MemoryContext` `write` and `recall` store under: `user` (`ctx.userId`, the
   * default), `agent` (`ctx.agentId`, notes every run of one agent shares) or `session`
   * (`ctx.sessionId`).
   */
  scope?: "user" | "agent" | "session";
}

/**
 * One LoopMem scope: the user, the agent or the session the memories belong to.
 *
 * @public
 */
export type LoopMemScope =
  | { readonly userId: string }
  | { readonly agentId: string }
  | { readonly sessionId: string };

/**
 * What {@link LoopMemAdapter.remember} sends besides the text.
 *
 * @public
 */
export interface LoopMemRememberOptions {
  /** A label to list by later, such as `instructions`, `index` or `reported` (1 to 64 characters). */
  readonly category?: string;
  /** `true` sends the text through LoopMem's extraction; default `false`, stored as it is. */
  readonly infer?: boolean;
  /** Flat key-value pairs kept with the memory, such as the id of a reported item. */
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  /** When the memory stops being valid, such as the end of a task. */
  readonly expiresAt?: Date;
  /** The same key sent again stores nothing new. */
  readonly idempotencyKey?: string;
}

/**
 * A memory as {@link LoopMemAdapter.remember} and {@link LoopMemAdapter.listScope} return it.
 *
 * @public
 */
export interface LoopMemMemory {
  readonly id: string;
  readonly text: string;
  readonly category?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt?: string;
  /** When a newer memory replaced it or it was forgotten; `undefined` while it is current. */
  readonly validUntil?: string;
}

/**
 * What {@link LoopMemAdapter.listScope} reads.
 *
 * @public
 */
export interface LoopMemListOptions {
  readonly category?: string;
  /** At most this many memories (default 100). */
  readonly limit?: number;
  /** Also return memories that stopped being valid (default `false`). */
  readonly includeInvalid?: boolean;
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
  readonly metadata?: unknown;
  readonly tInvalid?: unknown;
}

function memoryOf(item: LoopMemItem): LoopMemMemory {
  return {
    id: String(item.id ?? ""),
    text: String(item.text ?? ""),
    ...(typeof item.category === "string" ? { category: item.category } : {}),
    ...(typeof item.metadata === "object" && item.metadata !== null
      ? { metadata: item.metadata as Record<string, unknown> }
      : {}),
    ...(typeof item.createdAt === "string" ? { createdAt: item.createdAt } : {}),
    validUntil: typeof item.tInvalid === "string" ? item.tInvalid : undefined,
  };
}

/** The scope type and id of the `/v1/scopes/<type>/<id>` path. */
function pathOf(scope: LoopMemScope): string {
  if ("agentId" in scope) return `agent/${encodeURIComponent(scope.agentId)}`;
  if ("sessionId" in scope) return `session/${encodeURIComponent(scope.sessionId)}`;
  return `user/${encodeURIComponent(scope.userId)}`;
}

const MAX_PAGE = 100;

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
      ...this.#scopeOf("write", ctx),
      text,
      infer: typeof content !== "string",
    });
    const first = (body as { items?: LoopMemItem[] }).items?.[0];
    return mkMemoryId(ADAPTER_ID, typeof first?.id === "string" ? first.id : NOTHING_STORED);
  }

  async recall(query: string, ctx: MemoryContext, k = 10): Promise<MemoryFact[]> {
    if (k <= 0 || query.trim().length === 0) return [];
    const body = await this.#post("recall", "/v1/recall", {
      ...this.#scopeOf("recall", ctx),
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

  /**
   * Store `text` in `scope`. Without `infer` it is stored as it is; with `infer: true` LoopMem's
   * extraction keeps the facts it finds, possibly none, and marks the ones they replace as no
   * longer valid. Resolves with what was stored.
   */
  async remember(
    scope: LoopMemScope,
    text: string,
    opts: LoopMemRememberOptions = {},
  ): Promise<LoopMemMemory[]> {
    if (text.trim().length === 0) throw fail("remember: nothing to store", "invalid_input");
    // `JSON.stringify` leaves out the options that were not given.
    const body = await this.#post("remember", "/v1/remember", {
      ...scope,
      text,
      infer: opts.infer ?? false,
      category: opts.category,
      metadata: opts.metadata,
      expiresAt: opts.expiresAt?.toISOString(),
      idempotencyKey: opts.idempotencyKey,
    });
    return ((body as { items?: LoopMemItem[] }).items ?? []).map(memoryOf);
  }

  /**
   * The memories of `scope`, newest first, of one `category` when given. Only the current ones
   * unless `includeInvalid`: a memory a newer one replaced, or a forgotten one, is left out.
   */
  async listScope(scope: LoopMemScope, opts: LoopMemListOptions = {}): Promise<LoopMemMemory[]> {
    const limit = Math.max(1, Math.floor(opts.limit ?? MAX_PAGE));
    const found: LoopMemMemory[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.#page(scope, opts.category, limit - found.length, cursor);
      found.push(...(page.items ?? []).map(memoryOf));
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
    } while (cursor !== undefined && found.length < limit);
    return opts.includeInvalid === true ? found : found.filter((m) => m.validUntil === undefined);
  }

  async #page(
    scope: LoopMemScope,
    category: string | undefined,
    wanted: number,
    cursor: string | undefined,
  ): Promise<{ items?: LoopMemItem[]; nextCursor?: unknown }> {
    const query = new URLSearchParams({ limit: String(Math.min(wanted, MAX_PAGE)) });
    if (category !== undefined) query.set("category", category);
    if (cursor !== undefined) query.set("cursor", cursor);
    const path = `/v1/scopes/${pathOf(scope)}/memories?${query.toString()}`;
    return (await this.#call("list", "GET", path)) as {
      items?: LoopMemItem[];
      nextCursor?: unknown;
    };
  }

  /** Ask LoopMem to consolidate `scope`: merge duplicates and retire what newer memories replaced. */
  async reflect(
    scope: LoopMemScope,
    opts: { readonly maxIterations?: number } = {},
  ): Promise<unknown> {
    return this.#post("reflect", "/v1/reflect", {
      ...scope,
      maxIterations: opts.maxIterations,
    });
  }

  /** Forget the memory `memoryId` (an id {@link remember} or {@link listScope} returned). */
  async forget(memoryId: string): Promise<void> {
    await this.#post("forget", "/v1/forget", { memoryId });
  }

  #scopeOf(operation: string, ctx: MemoryContext): LoopMemScope {
    const scope = this.#opts.scope ?? "user";
    if (scope === "user") return { userId: ctx.userId };
    const id = scope === "agent" ? ctx.agentId : ctx.sessionId;
    if (id === undefined || id === "") {
      throw fail(`${operation}: the ${scope} scope needs ctx.${scope}Id`, "invalid_input");
    }
    return scope === "agent" ? { agentId: id } : { sessionId: id };
  }

  #headers(withBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {};
    if (withBody) headers["content-type"] = "application/json";
    const key = this.#opts.apiKey;
    if (key !== undefined && key !== "") headers.authorization = `Bearer ${key}`;
    return headers;
  }

  async #post(operation: string, path: string, payload: unknown): Promise<unknown> {
    return this.#call(operation, "POST", path, payload);
  }

  async #call(
    operation: string,
    method: "GET" | "POST",
    path: string,
    payload?: unknown,
  ): Promise<unknown> {
    const send = this.#opts.fetch ?? (fetch as FetchLike);
    let response: Response;
    try {
      response = await send(`${this.#base}${path}`, {
        method,
        headers: this.#headers(payload !== undefined),
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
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
      const body = (await response.json()) as {
        code?: unknown;
        message?: unknown;
      };
      if (typeof body.code !== "string") return "";
      return ` (${body.code}${typeof body.message === "string" ? `: ${body.message}` : ""})`;
    } catch {
      return "";
    }
  }
}
