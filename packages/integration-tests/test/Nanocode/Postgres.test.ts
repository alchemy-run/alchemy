import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as Postgres from "@alchemy.run/nanocode/Postgres";
import { describe, expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

const url = process.env.NANOCODE_POSTGRES_URL;

describe("Nanocode PostgreSQL", { tags: ["local", "provider:nanocode"] }, () => {
  test.effect.skipIf(!url)(
    "Postgres recovers expired leases and fences the previous holder",
    () => {
      const scope = `test_${crypto.randomUUID()}`;
      return Effect.scoped(
        Effect.gen(function* () {
          yield* Postgres.open(url!, { scope, actor: "user:test" });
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
        }),
      );
    },
  );

  test.effect.skipIf(!url)(
    "native PostgreSQL gates survive a Node restart and fence competing writers",
    () =>
      Effect.promise(async () => {
        const id = crypto.randomUUID();
        const script = fileURLToPath(new URL("./fixtures/PostgresSession.ts", import.meta.url));
        for (const phase of ["first", "second"])
          await promisify(execFile)("node", [script, id, phase], { timeout: 10000 });
      }),
    { timeout: 25000 },
  );

  test.effect.skipIf(!url)(
    "PostgreSQL resumes a harness and rejects stale session deletion",
    () =>
      Effect.promise(async () => {
        const script = fileURLToPath(new URL("./fixtures/PostgresHarness.ts", import.meta.url));
        await promisify(execFile)("node", [script], { timeout: 20000 });
      }),
    { timeout: 25000 },
  );

  test.effect.skipIf(!url)(
    "a PostgreSQL Effect Cluster alarm finishes an interrupted Nanocode turn exactly once",
    () =>
      Effect.promise(async () => {
        const script = fileURLToPath(new URL("./fixtures/ClusterFailover.ts", import.meta.url));
        await promisify(execFile)("node", [script], { timeout: 60000 });
      }),
    { timeout: 75000 },
  );
});
