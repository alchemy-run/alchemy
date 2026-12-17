/**
 * The moving parts of a spilled push's bounded-memory ingest (DESIGN
 * §22.16), kept out of `ingestPackFrom` so each can be read and tested on
 * its own: a wake-up signal between the pump's fibers, the read-ahead
 * window, ranged-read coalescing and the base cache of the delta rounds.
 */
import * as Effect from "effect/Effect";

/**
 * Wakes the fibers waiting on shared state. A waiter checks its condition,
 * and sleeps until the next {@link Signal.notify} if it does not hold yet;
 * an interrupted waiter is removed.
 */
export interface Signal {
  /** Wakes every waiter, which then re-checks its condition. */
  readonly notify: () => void;
  /** Completes once `ready()` holds. */
  readonly waitUntil: (ready: () => boolean) => Effect.Effect<void>;
}

export const makeSignal = (): Signal => {
  const waiters = new Set<() => void>();
  const notify = () => {
    const woken = [...waiters];
    waiters.clear();
    for (const wake of woken) wake();
  };
  const waitUntil = (ready: () => boolean): Effect.Effect<void> =>
    Effect.suspend(() =>
      ready()
        ? Effect.void
        : Effect.callback<void>((resume) => {
            const wake = () => resume(Effect.void);
            waiters.add(wake);
            return Effect.sync(() => {
              waiters.delete(wake);
            });
          }).pipe(Effect.andThen(waitUntil(ready))),
    );
  return { notify, waitUntil };
};

/**
 * How far a spilled push's producer may read (DESIGN §22.16): at most
 * `aheadBytes` past what the consumer still needs, more only when an entry
 * being stitched asks for it, and without limit once the consumer is done.
 * Offsets are pack-relative.
 */
export class ReadWindow {
  /** The settled boundary: everything below it is staged. */
  private settledTo = 12;
  /** While a large entry is hashed as it streams: how far it has read. */
  private streamingAt: number | undefined;
  /** A straddler being stitched needs the producer to read this far. */
  private wantUntil = 0;
  private done = false;

  constructor(private readonly aheadBytes: number) {}

  /** The lowest offset any later step still reads from the chunks. */
  neededFrom(): number {
    return this.streamingAt ?? this.settledTo;
  }

  /** Everything below `to` is staged; nothing is being stitched or streamed. */
  settle(to: number): void {
    this.settledTo = to;
    this.streamingAt = undefined;
    this.wantUntil = 0;
  }

  /** A large entry streaming through has read up to `at`. */
  streamTo(at: number): void {
    this.streamingAt = at;
  }

  /** Stitching an entry needs bytes up to `until`, past the window if need be. */
  want(until: number): void {
    this.wantUntil = Math.max(this.wantUntil, until);
  }

  /** The consumer has finished: the producer reads to the end. */
  finish(): void {
    this.done = true;
  }

  /** Whether the producer may read the chunk starting at `at`. */
  mayRead(at: number): boolean {
    return this.done || at < this.wantUntil || at - this.neededFrom() <= this.aheadBytes;
  }
}

/** One wanted byte range, and where its bytes go. */
export interface RangeRequest {
  readonly at: number;
  readonly length: number;
  readonly put: (bytes: Uint8Array) => void;
}

/** One ranged read covering several requests. */
export interface RangeGroup<R extends RangeRequest> {
  readonly start: number;
  readonly end: number;
  readonly items: ReadonlyArray<R>;
}

/**
 * Sorts `ranges` and merges neighbours closer than `gapBytes` into one
 * read of at most `maxBytes` (a single range larger than that is read
 * alone).
 */
export const coalesceRanges = <R extends RangeRequest>(
  ranges: ReadonlyArray<R>,
  options: { readonly gapBytes: number; readonly maxBytes: number },
): Array<RangeGroup<R>> => {
  const groups: Array<{ start: number; end: number; items: Array<R> }> = [];
  for (const r of [...ranges].sort((a, b) => a.at - b.at)) {
    const g = groups[groups.length - 1];
    if (
      g !== undefined &&
      r.at <= g.end + options.gapBytes &&
      r.at + r.length - g.start <= options.maxBytes
    ) {
      g.end = Math.max(g.end, r.at + r.length);
      g.items.push(r);
    } else {
      groups.push({ start: r.at, end: r.at + r.length, items: [r] });
    }
  }
  return groups;
};

/**
 * Recently used delta bases by entry index, evicted oldest-first past a
 * byte budget. A base larger than a quarter of the budget is not kept: it
 * would evict everything else.
 */
export class BaseCache<V extends { readonly bytes: Uint8Array }> {
  private readonly entries = new Map<number, V>();
  private used = 0;

  constructor(private readonly budgetBytes: number) {}

  get(key: number): V | undefined {
    return this.entries.get(key);
  }

  /** Bytes held. */
  get bytes(): number {
    return this.used;
  }

  set(key: number, value: V): void {
    if (value.bytes.length > this.budgetBytes / 4) return;
    const had = this.entries.get(key);
    if (had !== undefined) {
      this.entries.delete(key);
      this.used -= had.bytes.length;
    }
    this.entries.set(key, value);
    this.used += value.bytes.length;
    while (this.used > this.budgetBytes) {
      const [oldest, evicted] = this.entries.entries().next().value!;
      this.entries.delete(oldest);
      this.used -= evicted.bytes.length;
    }
  }
}
