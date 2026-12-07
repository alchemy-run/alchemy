import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Effect from "effect/Effect";

/** The documented async form: a plain `{ fetch }` module, served publicly. */
export const asyncHello = (greeting: string) =>
  Effect.gen(function* () {
    // The program runs with `node`; the platform default image has none.
    const base = yield* DaytonaV2.Image("Node", { image: "node:22-bookworm-slim" });
    return yield* DaytonaV2.Sandbox("AsyncHello", {
      image: base,
      main: `${import.meta.dirname}/async.ts`,
      public: true,
      env: { GREETING: greeting },
    });
  });

export type HelloEnv = { GREETING: string };
