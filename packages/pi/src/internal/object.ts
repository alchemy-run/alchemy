import type { Context } from "@earendil-works/chord";
import {
  type CommitResult,
  MemoryStorage,
  type Seq,
  type StorageWrite,
} from "@earendil-works/pi-durable";
import type { ObjectStorage } from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";
import { PiError } from "../Errors.ts";

/** Keys sort as numbers: a seq is a safe integer, at most 16 digits. */
const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** How many keys replay reads at once. */
const PAGE = 512;

/**
 * Pi's storage on an object's key-value storage: every commit is kept as
 * keys under `<prefix>log/`, one per write beside a marker that counts them,
 * and replayed into memory when the object opens it. Reads are memory's.
 *
 * A batch is stored before memory applies it, so a read never returns what
 * isn't stored, and a batch whose writes fail to store changes nothing.
 */
export class ObjectLogStorage extends MemoryStorage {
  readonly #storage: ObjectStorage;
  readonly #log: string;
  /** Commits run one at a time: each takes the next seq once the last is applied. */
  #tail: Promise<unknown> = Promise.resolve();

  private constructor(storage: ObjectStorage, prefix: string) {
    super();
    this.#storage = storage;
    this.#log = `${prefix}log/`;
  }

  /** Open the log under `prefix` and replay every commit it holds. */
  static async open(storage: ObjectStorage, prefix: string): Promise<ObjectLogStorage> {
    const opened = new ObjectLogStorage(storage, prefix);
    await opened.#replay();
    return opened;
  }

  /**
   * Apply `batches` one by one, each checked against the state the earlier
   * ones left; stops at the first one refused. Each batch is stored (one
   * transaction) before memory applies it; the receipts follow the last one.
   */
  override commit(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
    _context: Context,
  ): Promise<CommitResult> {
    return this.#exclusive(async () => {
      const seqs: Array<Seq> = [];
      let refused: { readonly error: unknown } | undefined;
      try {
        for (const writes of batches) {
          let prepared: ReturnType<MemoryStorage["prepareCommit"]>;
          try {
            prepared = this.prepareCommit(writes);
          } catch (error) {
            refused = { error };
            break;
          }
          await this.#store(prepared.seq, prepared.writes);
          seqs.push(prepared.apply());
        }
      } finally {
        // Also when a batch fails to store: the batches before it are stored, and their receipts stand.
        for (const [index, seq] of seqs.entries()) receive(index, seq);
      }
      return refused === undefined
        ? { stored: seqs.length }
        : { stored: seqs.length, refused: refused.error };
    });
  }

  /** Waits for the commit underway, then closes. */
  override async close(context: Context): Promise<void> {
    await this.#tail;
    return super.close(context);
  }

  #exclusive<A>(run: () => Promise<A>): Promise<A> {
    const result = this.#tail.then(run);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  #store(seq: Seq, writes: ReadonlyArray<StorageWrite>): Promise<void> {
    const commit = `${this.#log}${pad(seq, 16)}`;
    const entries: Record<string, unknown> = { [commit]: writes.length };
    for (const [index, write] of writes.entries()) entries[`${commit}/${pad(index, 6)}`] = write;
    const storage = this.#storage;
    return Effect.runPromise(
      storage.transaction(
        Effect.gen(function* () {
          // Pi allows one owner per storage. A seq that is already stored was
          // written by another one (a runner that lost the object's shard and
          // still runs it): refuse, so neither overwrites the other's commit.
          if ((yield* storage.get<number>(commit)) !== undefined) {
            return yield* new PiError({
              message: `Commit ${seq} is already stored: another instance of this object owns its storage`,
            });
          }
          yield* storage.put(entries);
        }),
      ),
    );
  }

  async #replay(): Promise<void> {
    // The marker `<seq>` sorts before its writes `<seq>/<index>`, and those before the next seq.
    let commit: { seq: Seq; count: number; writes: Array<StorageWrite> } | undefined;
    const apply = () => {
      if (commit === undefined) return;
      if (commit.writes.length !== commit.count) {
        throw new Error(
          `Commit ${commit.seq} holds ${commit.writes.length} of its ${commit.count} writes`,
        );
      }
      this.prepareCommit(commit.writes, commit.seq).apply();
    };
    let startAfter: string | undefined;
    for (;;) {
      const page = await Effect.runPromise(
        this.#storage.list<unknown>({
          prefix: this.#log,
          limit: PAGE,
          ...(startAfter === undefined ? {} : { startAfter }),
        }),
      );
      for (const [key, value] of page) {
        const [seq, index] = key.slice(this.#log.length).split("/");
        if (index === undefined) {
          apply();
          commit = { seq: Number(seq) as Seq, count: value as number, writes: [] };
        } else {
          commit?.writes.push(value as StorageWrite);
        }
        startAfter = key;
      }
      if (page.size < PAGE) break;
    }
    apply();
  }
}
