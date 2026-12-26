/**
 * The case every harness on AWS must pass for a turn that is stopped: the
 * suite gives `call` for its deployed fixture.
 */
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

export const stoppingCases = (options: {
  // Each suite's own `test`: what its bodies may need is the suite's to say.
  readonly test: (
    name: string,
    body: Effect.Effect<void, any, any>,
    options: { readonly timeout: number; readonly tags: ReadonlyArray<string> },
  ) => void;
  /** GET a route of the fixture with `session` and the rest of `query`. */
  readonly call: (path: string, query: Record<string, string>) => Effect.Effect<unknown, any, any>;
  /** The process whose sessions run commands. */
  readonly process: string;
}) => {
  const { test, call, process } = options;
  test(
    "a prompt whose turn is stopped fails with TurnFailed, and the session goes on",
    Effect.gen(function* () {
      const session = `stopping-${process.toLowerCase()}`;
      yield* call(`${process}/delete`, { session });
      const { stopped, next } = (yield* call(`${process}/stop`, {
        session,
        text: "Run this command: sleep 45; echo woke-$((6*7))",
        next: "Run this command: echo next-$((6*7))",
      })) as { readonly stopped: unknown; readonly next: unknown };
      expect(stopped).toMatchObject({
        _tag: "TurnFailed",
        process,
        key: session,
        stopReason: "cancelled",
      });
      expect(next).toMatchObject({ stopReason: "end_turn" });
      expect((next as { readonly text: string }).text).toContain("next-42");
      yield* call(`${process}/delete`, { session });
    }),
    { timeout: 300_000, tags: ["live"] },
  );
};
