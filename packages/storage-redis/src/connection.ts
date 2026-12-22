import { createClient, type RedisClientOptions } from "redis";

import { RedisStorageError, type RedisStorageOperation } from "./errors.js";

/**
 * What the stores need from a client: `createClient()` from `redis` returns one. The stores send
 * plain commands, so a client with modules, scripts or RESP3 works as well.
 *
 * @public
 */
export interface RedisCommandClient {
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  sendCommand<T = unknown>(args: ReadonlyArray<string | Buffer>): Promise<T>;
}

/** How a store reaches Redis or Valkey. @public */
export interface RedisConnectionOptions {
  /** A client you created. The store connects it if it is not open, and never closes it. */
  readonly client?: RedisCommandClient;
  /** `redis://` or `rediss://` URL for a client the store creates and closes on `dispose`. */
  readonly url?: string;
  /** Options for that client, merged over `url`. */
  readonly clientOptions?: RedisClientOptions;
  /** Put before every key the store writes. Default `"loopzero:"`. */
  readonly keyPrefix?: string;
}

/** Retries a lost connection 20 times, waiting up to a second between tries (about 17 seconds), then fails the calls waiting on it. */
function reconnectStrategy(retries: number, cause: Error): number | Error {
  return retries >= 20 ? cause : Math.min(100 * 2 ** retries, 1_000);
}

/** The client a store uses, created on first need when the store owns it. */
export class RedisConnection {
  readonly keyPrefix: string;
  private readonly given: RedisCommandClient | undefined;
  private owned: ReturnType<typeof createClient> | undefined;
  private connecting: Promise<RedisCommandClient> | undefined;

  constructor(
    owner: string,
    private readonly options: RedisConnectionOptions,
  ) {
    const sources = [options.client, options.url ?? options.clientOptions].filter(
      (value) => value !== undefined,
    ).length;
    if (sources !== 1) {
      throw new TypeError(
        `${owner}: give \`client\`, or \`url\` and \`clientOptions\`, exactly one way`,
      );
    }
    this.given = options.client;
    this.keyPrefix = options.keyPrefix ?? "loopzero:";
  }

  /** Send one command, wrapping a failure in {@link RedisStorageError}. */
  async send<T>(
    operation: RedisStorageOperation,
    args: ReadonlyArray<string | Buffer>,
    subject?: string,
  ): Promise<T> {
    const client = await this.open(operation, subject);
    try {
      return await client.sendCommand<T>(args);
    } catch (error) {
      throw new RedisStorageError(operation, error, subject);
    }
  }

  /** Close the client the store created. A client passed in `client` stays open. */
  async close(): Promise<void> {
    const owned = this.owned;
    this.owned = undefined;
    this.connecting = undefined;
    if (owned?.isOpen) await owned.close();
  }

  private open(operation: RedisStorageOperation, subject?: string): Promise<RedisCommandClient> {
    if (this.connecting === undefined) {
      this.connecting = this.connect().catch((error: unknown) => {
        this.connecting = undefined;
        throw error;
      });
    }
    return this.connecting.catch((error: unknown) => {
      throw new RedisStorageError(operation, error, subject);
    });
  }

  private async connect(): Promise<RedisCommandClient> {
    if (this.given !== undefined) {
      if (!this.given.isOpen) await this.given.connect();
      return this.given;
    }
    const client = createClient({
      ...this.options.clientOptions,
      ...(this.options.url === undefined ? {} : { url: this.options.url }),
      socket: { reconnectStrategy, ...this.options.clientOptions?.socket },
    } as RedisClientOptions);
    // Every command waiting on a lost connection rejects with the cause, which the store reports;
    // the event repeats it, and an emitter with no listener would end the process.
    client.on("error", () => undefined);
    this.owned = client as ReturnType<typeof createClient>;
    try {
      await client.connect();
    } catch (error) {
      this.owned = undefined;
      client.destroy();
      throw error;
    }
    return client as unknown as RedisCommandClient;
  }
}
