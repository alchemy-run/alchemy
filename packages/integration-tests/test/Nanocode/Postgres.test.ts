import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Postgres from "../../../nanocode/src/Postgres.ts";

const url = process.env.NANOCODE_POSTGRES_URL;

test.skipIf(!url)("Postgres recovers expired leases and fences the previous holder", async () => {
  const scope = `test_${crypto.randomUUID()}`;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* Postgres.open(url!, { scope, actor: "user:test" });
        const first = yield* Postgres.open(url!, { scope, actor: "user:test+first" });
        const second = yield* Postgres.open(url!, { scope, actor: "user:test+second" });
        const now = Date.now();
        expect(
          (yield* Effect.promise(() => first.board.post({ id: "job", spec: "work" }))).ok,
        ).toBe(true);
        const claim = yield* Effect.promise(() =>
          first.board.claim("job", { leaseMs: 100, atMs: now }),
        );
        expect(claim.ok).toBe(true);
        if (!claim.ok) throw new Error("claim failed");
        yield* Effect.promise(() => second.board.refresh());
        const recovered = yield* Effect.promise(() =>
          second.board.claim("job", { leaseMs: 1000, atMs: now + 200 }),
        );
        expect(recovered.ok && recovered.tookOver).toBe(true);
        if (!recovered.ok) throw new Error("recovery failed");
        const stale = yield* Effect.promise(() =>
          first.board.finish("job", claim.claim, { done: "stale" }, now + 201),
        );
        expect(stale.ok).toBe(false);
        const finish = yield* Effect.promise(() =>
          second.board.finish("job", recovered.claim, { done: "done" }, now + 201),
        );
        expect(finish.ok).toBe(true);
        void root;
      }),
    ),
  );
});
