/**
 * A single-consumer async queue: producers `push` events, `fail` with an error or `end`; one
 * `for await` reads them in order. Bounded, so a consumer that stops reading cannot grow it
 * without limit: past the bound the channel fails with what `overflow` builds.
 */
export class EventChannel<T> implements AsyncIterable<T> {
  private readonly queue: T[] = [];
  private waiter: ((result: IteratorResult<T>) => void) | undefined;
  private rejecter: ((error: unknown) => void) | undefined;
  private failure: { error: unknown } | undefined;
  private ended = false;
  private iterated = false;

  constructor(
    private readonly limit: number,
    private readonly overflow: () => unknown,
  ) {}

  /** Whether `end` or `fail` has been called. */
  get settled(): boolean {
    return this.ended || this.failure !== undefined;
  }

  push(event: T): void {
    if (this.settled) return;
    if (this.waiter !== undefined) {
      this.take()({ value: event, done: false });
      return;
    }
    if (this.queue.length >= this.limit) {
      this.fail(this.overflow());
      return;
    }
    this.queue.push(event);
  }

  /** End after the queued events. Ignored once settled. */
  end(): void {
    if (this.settled) return;
    this.ended = true;
    if (this.waiter !== undefined) this.take()({ value: undefined, done: true });
  }

  /** Fail after the queued events. Ignored once settled: the first outcome wins. */
  fail(error: unknown): void {
    if (this.settled) return;
    this.failure = { error };
    if (this.rejecter !== undefined) {
      const reject = this.rejecter;
      this.take();
      reject(error);
    }
  }

  private take(): (result: IteratorResult<T>) => void {
    const resolve = this.waiter as (result: IteratorResult<T>) => void;
    this.waiter = undefined;
    this.rejecter = undefined;
    return resolve;
  }

  private next(): Promise<IteratorResult<T>> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve({ value: queued, done: false });
    if (this.failure !== undefined) return Promise.reject(this.failure.error);
    if (this.ended) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => {
      this.waiter = resolve;
      this.rejecter = reject;
    });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.iterated) throw new TypeError("a realtime transcription stream has one reader");
    this.iterated = true;
    return {
      next: () => this.next(),
      return: async () => {
        this.end();
        return { value: undefined, done: true };
      },
    };
  }
}
