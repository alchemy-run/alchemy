import { strict as assert } from "node:assert";
import { PostgresStorage } from "@alchemy.run/nanocode/Postgres";
import { controls, open, Storage } from "@alchemy.run/nanocode/Runtime";
import * as Effect from "effect/Effect";
import { databaseUrl } from "./databaseUrl.ts";
import model from "./ModelWorker.ts";

const [id, phase, schema] = process.argv.slice(2);
if (!id || !phase || !schema) throw new Error("Missing session ID, test phase or schema");

await Effect.runPromise(
  Effect.gen(function* () {
    const storage = yield* Storage;
    const session = { id: "fence-" + id, key: 1n };
    const shard = storage.gates!.namespace.getByName("0");
    yield* Effect.promise(async () => {
      const first = await shard.claim(session);
      const second = await shard.claim(session);
      const write = (head: typeof first) =>
        shard.append({
          session,
          head,
          epoch: head.epoch,
          seq: head.last + 1,
          compaction: false,
          gate: new Uint8Array(8),
          chunks: new Uint8Array(),
        });
      assert.equal((await write(first)).status, "fenced");
      const competing = await Promise.all([write(second), write(second)]);
      assert.deepEqual(competing.map((result) => result.status).sort(), ["committed", "fenced"]);
    });
    const runtime = yield* open(
      {
        scope: "test",
        session_id: id,
        provider: "claude",
        model: "claude-haiku-5-5",
        claude_orchestration: "direct",
        subscription: false,
        endpoint: "https://example.com",
      },
      { dispatch: async () => model.fetch() },
    );
    const sessionControls = controls(runtime);
    yield* Effect.gen(function* () {
      if (phase !== "first") {
        assert.equal(
          (yield* Effect.promise(() => runtime.turn("test", "first")))?.report.status,
          "completed",
        );
        const page = yield* Effect.promise(() => runtime.page("test", 0, 100));
        assert.ok(JSON.stringify(page.events).includes("split-ok"));
      }
      const input = {
        request_id: phase,
        prompt: phase === "first" ? crypto.randomUUID().repeat(30000) : "again",
        metadata: {},
      };
      assert.equal((yield* sessionControls.submit("test", input)).submitted, "accepted");
      const edit = yield* Effect.flip(
        sessionControls.replaceQueued("test", phase, "edit", "replacement"),
      );
      assert.equal(edit._tag, "HarnessError");
      assert.match(edit.message, /minimum write set session keeps no queued edits/);
      assert.equal((yield* sessionControls.drive(phase)).finished?.report.status, "completed");
      assert.equal((yield* sessionControls.submit("test", input)).submitted, "existing");
    });
    if (phase === "second") {
      assert.deepEqual(yield* sessionControls.pending("test"), []);
      assert.ok("snapshot" in (yield* sessionControls.snapshot()));
      yield* sessionControls.settings({ thinking: "low" });
      assert.equal((yield* sessionControls.sideQuestion("What did you say?")).text, "split-ok");
      assert.deepEqual(yield* sessionControls.compact, { compacted: true });
    }
  }).pipe(Effect.scoped, Effect.provide(PostgresStorage(databaseUrl, { schema }))),
);
