import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:flow", "live"];

/** An out-of-band call that waits out the tenant-wide 429 other suites cause. */
const oob = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

const waitUntilGone = (flowId: string) =>
  oob(auth0.getFlow({ id: flowId })).pipe(
    Effect.as("found" as const),
    Effect.catchTag("FlowNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const storeVars: Auth0.FlowAction = {
  id: "store_company",
  type: "FLOW",
  action: "STORE_VARS",
  params: { vars: { company: "{{fields.company}}" } },
};

/**
 * A vault connection (kept in every step) and a flow: one action, the
 * action plus an HTTP request through the vault, or no actions.
 */
const app = (actions: "one" | "two" | "none") =>
  Effect.gen(function* () {
    const vault = yield* Auth0.FlowVaultConnection("Vault", {
      appId: "HTTP",
      // A dummy token: the flow never runs.
      setup: { type: "BEARER", token: Redacted.make("alchemy-flow-test-token") },
    });
    const flow = yield* Auth0.Flow("Flow", {
      actions:
        actions === "none"
          ? undefined
          : actions === "one"
            ? [storeVars]
            : [
                storeVars,
                {
                  id: "notify",
                  type: "HTTP",
                  action: "SEND_REQUEST",
                  params: {
                    connection_id: vault.connectionId,
                    url: "https://example.com/hook",
                    method: "POST",
                  },
                },
              ],
    });
    return { vault, flow };
  });

test.provider(
  "create a flow, update its actions, clear them, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("one"));
      const { flowId } = first.flow;
      expect(flowId.startsWith("af_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.flow.name)).toBe(true);

      const fetched = yield* oob(auth0.getFlow({ id: flowId }));
      expect(fetched.name).toEqual(first.flow.name);
      expect(fetched.actions).toEqual([{ ...storeVars, allow_failure: false, mask_output: false }]);

      // Update in place: an HTTP request through the vault connection.
      const second = yield* stack.deploy(app("two"));
      expect(second.flow.flowId).toEqual(flowId);
      const updated = yield* oob(auth0.getFlow({ id: flowId }));
      expect(updated.actions?.map((action) => action.id)).toEqual(["store_company", "notify"]);
      const notify = updated.actions?.[1] as auth0.FlowActionHttpSendRequest;
      expect(notify.params.connection_id).toEqual(second.vault.connectionId);

      // Redeploying the same actions sends nothing.
      yield* stack.deploy(app("two"));
      const same = yield* oob(auth0.getFlow({ id: flowId }));
      expect(same.updated_at).toEqual(updated.updated_at);

      // Actions left out that an earlier deploy set are removed.
      yield* stack.deploy(app("none"));
      const cleared = yield* oob(auth0.getFlow({ id: flowId }));
      expect(cleared.actions ?? []).toEqual([]);

      const provider = yield* Provider.findProvider(Auth0.Flow);
      const listed = yield* provider.list();
      expect(listed.some((flow) => flow.flowId === flowId)).toBe(true);
      expect(listed.every((flow) => Auth0.hasPhysicalNameShape(flow.name))).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(flowId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
