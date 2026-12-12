import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as policies from "@distilled.cloud/auth0/unstable/auth0";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api, auth0Applications } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:ratelimitpolicy", "live"];

/** An out-of-band call that waits out the tenant-wide 429 other suites cause. */
const oob = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

const waitUntilGone = (policyId: string) =>
  oob(policies.getRateLimitPolicy({ id: policyId })).pipe(
    Effect.as("found" as const),
    Effect.catchTag("RateLimitPolicyNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** Two applications (both kept in every step) and a policy on one of them. */
const app = (target: "First" | "Second", configuration: Auth0.RateLimitPolicyConfiguration) =>
  Effect.gen(function* () {
    const first = yield* Auth0.Client("First", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const second = yield* Auth0.Client("Second", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const client = target === "First" ? first : second;
    const policy = yield* Auth0.RateLimitPolicy("Limit", {
      consumerSelector: Output.interpolate`client_id:${client.clientId}`,
      configuration,
    });
    return { first, second, policy };
  });

test.provider(
  "create a rate limit policy on an application, update it, replace it on another application, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("First", { action: "log", limit: 50 }));
      const { policyId } = first.policy;
      expect(policyId.startsWith("rlp_")).toBe(true);
      expect(first.policy.consumerSelector).toEqual(`client_id:${first.first.clientId}`);
      expect(first.policy.resource).toEqual("oauth_authentication_api");
      expect(first.policy.consumer).toEqual("client");

      const fetched = yield* oob(policies.getRateLimitPolicy({ id: policyId }));
      expect(fetched.consumer_selector).toEqual(`client_id:${first.first.clientId}`);
      expect(fetched.configuration).toEqual({ action: "log", limit: 50 });

      // Update in place: block above 20, then redirect above 10.
      const second = yield* stack.deploy(app("First", { action: "block", limit: 20 }));
      expect(second.policy.policyId).toEqual(policyId);
      expect((yield* oob(policies.getRateLimitPolicy({ id: policyId }))).configuration).toEqual({
        action: "block",
        limit: 20,
      });

      const third = yield* stack.deploy(
        app("First", { action: "redirect", limit: 10, redirectUri: "https://example.com/slow" }),
      );
      expect(third.policy.policyId).toEqual(policyId);
      expect((yield* oob(policies.getRateLimitPolicy({ id: policyId }))).configuration).toEqual({
        action: "redirect",
        limit: 10,
        redirect_uri: "https://example.com/slow",
      });

      // `list` holds the policies that target an application Alchemy created.
      const provider = yield* Provider.findProvider(Auth0.RateLimitPolicy);
      const listed = yield* provider.list();
      expect(listed.some((policy) => policy.policyId === policyId)).toBe(true);

      // Another application replaces the policy.
      const moved = yield* stack.deploy(app("Second", { action: "allow" }));
      expect(moved.policy.policyId).not.toEqual(policyId);
      expect(moved.policy.consumerSelector).toEqual(`client_id:${moved.second.clientId}`);
      expect(moved.policy.configuration).toEqual({ action: "allow" });
      expect(yield* waitUntilGone(policyId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(moved.policy.policyId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);
