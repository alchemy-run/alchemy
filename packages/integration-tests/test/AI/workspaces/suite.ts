/**
 * A suite for a platform whose sandboxes a Cloudflare Worker creates
 * (Daytona, Modal, E2B): deploy the Worker that hosts the desk, run the
 * conformance cases against it, and check the pairing the platform refuses.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import { conformance, refuses } from "./conformance.ts";

export const hostedSuite = (options: {
  /** The stack's name, and the suite's. */
  readonly name: string;
  readonly providers: Layer.Layer<any, never, Alchemy.StackServices>;
  /** The Worker that answers the conformance routes. */
  readonly api: Effect.Effect<{ readonly url: unknown }, any, any>;
  /** Whether a sandbox's files outlive a `suspend`. */
  readonly lasting: boolean;
  /** A pairing the platform cannot serve, and what its deploy says. */
  readonly refused?: {
    readonly pairing: string;
    readonly program: Effect.Effect<unknown, any, any>;
    readonly message: string;
  };
  readonly tags: ReadonlyArray<string>;
  /**
   * Skip the deploy and its cases, where the account lacks what the
   * platform gates (E2B enables volumes per team). The refusal still runs:
   * it comes before anything is created.
   */
  readonly gated?: boolean;
  /** Each case's timeout. */
  readonly timeout?: number;
}) => {
  const { providers } = options;
  const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
  const tags = [...options.tags, "live"];
  const timeout = options.timeout ?? 300_000;

  const Stack = Alchemy.Stack(
    options.name,
    { providers, state: Cloudflare.state() },
    Effect.gen(function* () {
      const api = yield* options.api;
      return { url: (api.url as { as<T>(): T }).as<string>() };
    }) as Effect.Effect<{ url: string }, never, never>,
  );
  const refusedStack = Core.scratchStack({ providers }, `${options.name}Refused`);

  describe.skipIf(!!process.env.FAST).sequential(options.name, { tags }, () => {
    if (options.gated !== true) {
      // The first deploy builds the base the sandboxes start from.
      const stack = beforeAll(deploy(Stack), { timeout: 900_000 });
      afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 900_000 });

      conformance({
        test,
        url: Effect.map(stack, ({ url }) => url),
        lasting: options.lasting,
        tags,
        timeout,
      });
    }

    if (options.refused !== undefined) {
      refuses({
        test,
        pairing: options.refused.pairing,
        deploy: refusedStack.deploy(options.refused.program as Effect.Effect<unknown>),
        message: options.refused.message,
        tags,
        timeout: 120_000,
      });
    }
  });
};
