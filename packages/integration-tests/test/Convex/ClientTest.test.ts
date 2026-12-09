import * as Convex from "@alchemy.run/convex";
import { expect, it } from "@alchemy.run/test";
import { convexTest } from "convex-test";
import * as Effect from "effect/Effect";
import schema from "./fixtures/effect/convex/schema.ts";
import { AddMessage, ListMessages, Secret } from "./fixtures/effect/src/messages.ts";

// What `import.meta.glob("./convex/**/*.ts")` gives under Vite. convex-test
// finds the functions' root by the `_generated` directory, which it never loads.
const modules = {
  "/convex/_generated/api.js": async () => ({}),
  "/convex/messages.ts": () => import("./fixtures/effect/convex/messages.ts"),
};

it.effect(
  "a test calls functions by their declarations against convex-test's backend",
  () => {
    const runtime = globalThis.__ALCHEMY_RUNTIME__;
    return Effect.gen(function* () {
      const convex = yield* Convex.Client;
      const id = yield* convex.mutation(AddMessage, { channel: "test", body: "hi" });
      const messages = yield* convex.query(ListMessages, { channel: "test" });
      expect(messages.map((row) => row._id)).toEqual([id]);
      expect(messages[0]?.sentAt).toBeInstanceOf(Date);
      // Typed failures, the function's own and its middleware's, decode in memory too.
      const empty = yield* convex
        .mutation(AddMessage, { channel: "", body: "hi" })
        .pipe(Effect.flip);
      expect(empty._tag).toBe("EmptyChannel");
      const anonymous = yield* convex.mutation(Secret, {}).pipe(Effect.flip);
      expect(anonymous._tag).toBe("NotSignedIn");
    }).pipe(
      Effect.provide(Convex.ClientTest(convexTest(schema, modules))),
      // Serving a function sets the flag bindings read in a deployed runtime.
      Effect.ensuring(Effect.sync(() => void (globalThis.__ALCHEMY_RUNTIME__ = runtime))),
    );
  },
  // Serving a function marks the process as an Alchemy runtime.
  { tags: ["unit", "provider:convex", "local"], exclusive: true },
);
