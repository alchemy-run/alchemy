import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { asyncHello } from "./fixtures/program/resources.ts";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const getJson = (url: string) =>
  Effect.gen(function* () {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    return yield* client.get(url).pipe(
      Effect.flatMap((r) => r.json),
      // A fresh preview URL can take a few seconds to start serving.
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
    );
  });

const gone = (sandboxId: string) =>
  sandboxes.getSandbox({ sandbox_id: sandboxId }).pipe(
    Effect.map((s) => s.status === "deleted" || s.status === "deleting"),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "serve a plain async { fetch } program over its preview URL, redeploy new env, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const hello = yield* stack.deploy(asyncHello("hello"));
      expect(hello.url).toBeTypeOf("string");
      expect(yield* getJson(`${hello.url}/x`)).toEqual({ greeting: "hello", path: "/x" });

      // New env restarts the program in the same sandbox.
      const again = yield* stack.deploy(asyncHello("hej"));
      expect(again.sandboxId).toBe(hello.sandboxId);
      const updated = yield* getJson(`${again.url}/y`).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (body) => (body as { greeting?: string }).greeting === "hej",
          times: 15,
        }),
      );
      expect(updated).toEqual({ greeting: "hej", path: "/y" });

      yield* stack.destroy();
      expect(yield* gone(hello.sandboxId)).toBe(true);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
