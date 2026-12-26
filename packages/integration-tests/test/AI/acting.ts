/**
 * The cases every harness that hands the model's rounds to something else
 * must pass for middleware: the suite gives `call` for its deployed
 * fixture, and `restart`, which makes the host start again.
 */
import type * as AI from "@alchemy.run/ai";
import { expect } from "@alchemy.run/test";
import * as lambda from "@distilled.cloud/aws/lambda";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/**
 * Make a Lambda Function start again: changing its configuration retires
 * every instance, so the next request reaches one that remembers nothing.
 */
export const restartFunction = Effect.fn(function* (functionName: string, mark: string) {
  yield* lambda.updateFunctionConfiguration({
    FunctionName: functionName,
    Description: `restarted for ${mark}`,
  });
  yield* lambda.getFunctionConfiguration({ FunctionName: functionName }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (configuration) => configuration.LastUpdateStatus !== "InProgress",
      times: 45,
    }),
  );
});

interface Asked {
  readonly text?: string;
  readonly refused?: string;
  readonly metered: ReadonlyArray<string>;
}

export const actingCases = (options: {
  // Each suite's own `test`: what its bodies may need is the suite's to say.
  readonly test: (
    name: string,
    body: Effect.Effect<void, any, any>,
    options: { readonly timeout: number; readonly tags: ReadonlyArray<string> },
  ) => void;
  /** The suite's `test.provider`: its bodies may call the cloud. */
  readonly provider: (
    name: string,
    body: () => Effect.Effect<void, any, any>,
    options: { readonly timeout: number; readonly tags: ReadonlyArray<string> },
  ) => void;
  /** GET a route of the fixture with `session` and the rest of `query`. */
  readonly call: (path: string, query: Record<string, string>) => Effect.Effect<unknown, any, any>;
  /** Make the host start again, so nothing it kept in memory is left. */
  readonly restart: Effect.Effect<void, any, any>;
  /** A name no other suite uses. */
  readonly run: string;
}) => {
  const { test, provider, restart, run } = options;
  // A route that broke says how: fail with that, not with a missing field.
  const call = (path: string, query: Record<string, string>) =>
    Effect.flatMap(options.call(path, query), (body) =>
      typeof body === "object" && body !== null && "failed" in body
        ? Effect.fail(new Error(String(body.failed)))
        : Effect.succeed(body),
    );
  const WHO = "Who is the customer?";

  test(
    "a tool behind middleware runs as whoever the session was started as, and the model's middleware runs for them",
    Effect.gen(function* () {
      const session = `${run}-ada`;
      const asked = (yield* call("Teller/act", { session, customer: "ada", text: WHO })) as Asked;
      // Only the tool writes this, from what the session was started as.
      expect(asked.text).toContain("customer-ada-verified");
      // The model's middleware ran, for the session's customer and nobody else.
      expect(asked.metered.length).toBeGreaterThan(0);
      expect(new Set(asked.metered)).toEqual(new Set(["ada"]));
    }),
    { timeout: 300_000, tags: ["live"] },
  );

  provider(
    "a session still acts as its customer once the host has started again",
    () =>
      Effect.gen(function* () {
        const session = `${run}-ada`;
        yield* restart;
        const asked = (yield* call("Teller/ask", { session, text: WHO })) as Asked;
        expect(asked.text).toContain("customer-ada-verified");
        expect(new Set(asked.metered)).toEqual(new Set(["ada"]));
        yield* call("Teller/forget", { session });
      }),
    { timeout: 300_000, tags: ["live"] },
  );

  test(
    "a model's middleware that refuses stops the turn before the model answers",
    Effect.gen(function* () {
      const session = `${run}-mallory`;
      const asked = (yield* call("Teller/act", {
        session,
        customer: "mallory",
        text: WHO,
      })) as Asked;
      expect(asked.refused).toContain("refused the turn");
      // The meter is after the check in the list: it never ran.
      expect(asked.metered).toEqual([]);
      // Nothing was said: the model was never asked.
      const said = (yield* call("Teller/said", { session })) as AI.SessionPage;
      expect(said.items.filter((entry) => entry.item.type === "assistant")).toEqual([]);
      yield* call("Teller/forget", { session });
    }),
    { timeout: 300_000, tags: ["live"] },
  );
};
