import {
  type Collection,
  type Db,
  type Document,
  MongoClient,
  type MongoClientOptions,
} from "mongodb";

import { MongoStorageError, type MongoStorageOperation } from "./errors.js";

/** How a store reaches MongoDB. @public */
export interface MongoConnectionOptions {
  /** A client you created. The store connects it on first use and never closes it. */
  readonly client?: MongoClient;
  /** `mongodb://` or `mongodb+srv://` URL for a client the store creates and closes on `dispose`. */
  readonly url?: string;
  /** Options for that client. */
  readonly clientOptions?: MongoClientOptions;
  /** The database. Default `"loopzero"`. */
  readonly database?: string;
  /** Put before every collection name the store uses. Default `"loopzero_"`. */
  readonly collectionPrefix?: string;
}

/** The client and database a store uses, created on first need when the store owns them. */
export class MongoConnection {
  private readonly prefix: string;
  private readonly databaseName: string;
  private owned: MongoClient | undefined;
  private opening: Promise<Db> | undefined;
  private readonly prepared = new Map<string, Promise<void>>();

  constructor(
    owner: string,
    private readonly options: MongoConnectionOptions,
  ) {
    if ((options.client === undefined) === (options.url === undefined)) {
      throw new TypeError(`${owner}: give \`client\` or \`url\`, exactly one`);
    }
    if (options.client !== undefined && options.clientOptions !== undefined) {
      throw new TypeError(`${owner}: \`clientOptions\` applies only to a client made from \`url\``);
    }
    this.prefix = options.collectionPrefix ?? "loopzero_";
    this.databaseName = options.database ?? "loopzero";
  }

  /**
   * Run `body` on the collection `<collectionPrefix><name>`, after `prepare` ran once on it for this
   * store (to create its indexes). A failure is wrapped in {@link MongoStorageError}.
   */
  async run<T>(
    operation: MongoStorageOperation,
    name: string,
    subject: string | undefined,
    body: (collection: Collection<Document>) => Promise<T>,
    prepare?: (collection: Collection<Document>) => Promise<unknown>,
  ): Promise<T> {
    try {
      const db = await this.open();
      const collection = db.collection(`${this.prefix}${name}`);
      if (prepare !== undefined) await this.prepareOnce(name, () => prepare(collection));
      return await body(collection);
    } catch (error) {
      if (
        error instanceof MongoStorageError ||
        !(error instanceof Error && error.name.startsWith("Mongo"))
      ) {
        throw error;
      }
      throw new MongoStorageError(operation, error, subject);
    }
  }

  /** Close the client the store created. A client passed in `client` stays open. */
  async close(): Promise<void> {
    const owned = this.owned;
    this.owned = undefined;
    this.opening = undefined;
    this.prepared.clear();
    await owned?.close();
  }

  private prepareOnce(name: string, prepare: () => Promise<unknown>): Promise<void> {
    let ready = this.prepared.get(name);
    if (ready === undefined) {
      ready = prepare().then(() => undefined);
      ready.catch(() => this.prepared.delete(name));
      this.prepared.set(name, ready);
    }
    return ready;
  }

  private open(): Promise<Db> {
    if (this.opening === undefined) {
      this.opening = this.connect().catch((error: unknown) => {
        this.opening = undefined;
        throw error;
      });
    }
    return this.opening;
  }

  private async connect(): Promise<Db> {
    const client =
      this.options.client ??
      new MongoClient(this.options.url as string, this.options.clientOptions);
    if (this.options.client === undefined) this.owned = client;
    try {
      await client.connect();
    } catch (error) {
      if (this.owned === client) {
        this.owned = undefined;
        await client.close().catch(() => undefined);
      }
      throw error;
    }
    return client.db(this.databaseName);
  }
}
