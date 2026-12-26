import { strict as assert } from "node:assert";
import { PostgresStorage } from "@alchemy.run/nanocode/Postgres";
import { controls, open } from "@alchemy.run/nanocode/Runtime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { databaseUrl } from "./databaseUrl.ts";
import model from "./ModelWorker.ts";

const [id, phase, schema] = process.argv.slice(2);
if (!id || !phase || !schema) throw new Error("Missing session ID, test phase or schema");

const opened = (session_id: string) =>
  open(
    {
      scope: "test",
      session_id,
      provider: "claude",
      model: "claude-haiku-5-5",
      claude_orchestration: "direct",
      subscription: false,
      endpoint: "https://example.com",
    },
    { dispatch: async () => model.fetch() },
  );
const turn = Effect.fnUntraced(function* (
  { submit, drive }: ReturnType<typeof controls>,
  request_id: string,
) {
  yield* submit("test", { request_id, prompt: request_id, metadata: {} });
  return (yield* drive(request_id)).finished?.report.status;
});

await Effect.runPromise(
  Effect.gen(function* () {
    const runtime = yield* opened(id);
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
    if (phase === "first") {
      // The runtime that wrote last owns the session's log.
      const first = controls(yield* opened("fence-" + id));
      assert.equal(yield* turn(first, "one"), "completed");
      const second = controls(yield* opened("fence-" + id));
      assert.equal(yield* turn(second, "two"), "completed");
      assert.ok(Exit.isFailure(yield* Effect.exit(turn(first, "three"))));
    }
    if (phase === "second") {
      assert.deepEqual(yield* sessionControls.pending("test"), []);
      assert.ok("snapshot" in (yield* sessionControls.snapshot()));
      yield* sessionControls.settings({ thinking: "low" });
      assert.equal((yield* sessionControls.sideQuestion("What did you say?")).text, "split-ok");
      assert.deepEqual(yield* sessionControls.compact, { compacted: true });
    }
  }).pipe(Effect.scoped, Effect.provide(PostgresStorage(databaseUrl, { schema }))),
);
