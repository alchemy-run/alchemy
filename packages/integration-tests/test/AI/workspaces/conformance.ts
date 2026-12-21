/**
 * The cases every pairing of an `AI.Sandboxes` Layer and an `AI.Workspaces`
 * Layer passes, driven over HTTP against a deployed fixture that answers
 * `workspaceRoutes` (see `app.ts`). A suite calls {@link conformance} once
 * per pairing it deploys, and {@link refuses} for a pairing its platform
 * cannot serve.
 */
import { expect } from "@alchemy.run/test";
import type * as Test from "@alchemy.run/test/Alchemy";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";

/** A deployed fixture, and what its workspaces promise. */
export interface Pairing {
  /** The file's `test`, from `Test.make`. */
  readonly test: Test.TestApi["test"];
  /** The fixture's base URL, once it serves. */
  readonly url: Effect.Effect<string>;
  /**
   * Whether a sandbox's files outlive a `suspend`. `AI.EphemeralWorkspaces`
   * on a platform that keeps nothing does not, and its case checks that a
   * suspended sandbox still opens.
   */
  readonly lasting: boolean;
  /** Each case's tags, including its kind: `"local"` or `"live"`. */
  readonly tags: ReadonlyArray<string>;
  /** Each case's timeout. */
  readonly timeout: number;
}

/**
 * Sandboxes are not resources of the stack: the keys are the same on every
 * run, and the cases remove them first and last.
 */
const FIRST = "conformance-a";
const SECOND = "conformance-b";

export const conformance = (pairing: Pairing) => {
  const { test, timeout } = pairing;
  const tags = [...pairing.tags];
  // A URL that was just deployed answers with its platform's own pages from
  // some of its locations for a while. Every action can be repeated, so such
  // an answer is asked for again; the fixture's own failures are plain text.
  class NotServing extends Data.TaggedError("NotServing")<{ readonly message: string }> {}
  class Refused extends Data.TaggedError("Refused")<{ readonly message: string }> {}
  const call = (action: string, key: string) =>
    Effect.gen(function* () {
      const base = (yield* pairing.url).replace(/\/+$/, "");
      const response = yield* HttpClient.get(`${base}/workspace/${action}?key=${key}`);
      const body = yield* response.text;
      if (response.status === 200) return JSON.parse(body) as Record<string, unknown>;
      const message = `${response.status} ${body}`;
      return yield* body.trimStart().startsWith("<!DOCTYPE html")
        ? new NotServing({ message })
        : new Refused({ message });
    }).pipe(
      Effect.retry({
        while: (error) => error._tag === "NotServing",
        schedule: Schedule.spaced("2 seconds"),
        times: 30,
      }),
    );

  test(
    "a workspace keeps what a sandbox wrote, from one call to the next",
    Effect.gen(function* () {
      yield* call("remove", FIRST);
      yield* call("remove", SECOND);
      expect(yield* call("read", FIRST)).toEqual({ text: null });
      yield* call("write", FIRST);
      expect(yield* call("read", FIRST)).toEqual({ text: `kept by ${FIRST}\n` });
    }),
    { timeout, tags },
  );

  test(
    "another sandbox works in a directory of its own",
    Effect.gen(function* () {
      // The same relative path names another file.
      expect(yield* call("read", SECOND)).toEqual({ text: null });
      yield* call("write", SECOND);
      expect(yield* call("read", FIRST)).toEqual({ text: `kept by ${FIRST}\n` });
      expect(yield* call("read", SECOND)).toEqual({ text: `kept by ${SECOND}\n` });
    }),
    { timeout, tags },
  );

  test(
    pairing.lasting
      ? "a suspended sandbox opens again with its files"
      : "a suspended sandbox opens again",
    Effect.gen(function* () {
      expect(yield* call("suspend", FIRST)).toEqual({ suspended: true });
      // Suspending what is not running does nothing.
      expect(yield* call("suspend", FIRST)).toEqual({ suspended: true });
      const read = yield* call("read", FIRST);
      if (pairing.lasting) expect(read).toEqual({ text: `kept by ${FIRST}\n` });
    }),
    { timeout, tags },
  );

  test(
    "a removed sandbox's workspace is gone, and its key opens an empty one",
    Effect.gen(function* () {
      expect(yield* call("remove", FIRST)).toEqual({ removed: true });
      expect(yield* call("read", FIRST)).toEqual({ text: null });
      // The other sandbox's files are its own.
      expect(yield* call("read", SECOND)).toEqual({ text: `kept by ${SECOND}\n` });
      yield* call("remove", FIRST);
      yield* call("remove", SECOND);
    }),
    { timeout, tags },
  );
};

/**
 * A pairing the platform cannot serve fails its deploy, and says why:
 * `deploy` must fail with a message that includes `message`. Nothing is
 * created, since the refusal comes while the program is constructed.
 */
export const refuses = <R>(options: {
  readonly test: Test.TestApi["test"];
  /** What is refused, for the case's name: "a bucket workspace on a Lambda Function". */
  readonly pairing: string;
  readonly deploy: Effect.Effect<unknown, unknown, R>;
  readonly message: string;
  /** The case's tags, including its kind. */
  readonly tags: ReadonlyArray<string>;
  readonly timeout: number;
}) =>
  options.test(
    `${options.pairing} is refused when it deploys`,
    Effect.gen(function* () {
      const exit = yield* Effect.exit(options.deploy);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) expect(Cause.pretty(exit.cause)).toContain(options.message);
    }) as Effect.Effect<void, never, never>,
    { timeout: options.timeout, tags: [...options.tags] },
  );
