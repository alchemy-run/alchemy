import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:networkacl", "live"];

/**
 * Tenant ACL Management is an Enterprise feature: the test tenant answers
 * 403 "Please upgrade your subscription to enable Tenant ACL Management."
 * Set `AUTH0_TEST_NETWORK_ACL=1` on an entitled tenant to run the lifecycle.
 */
const entitled = !!process.env.AUTH0_TEST_NETWORK_ACL;

/**
 * Safety: every rule here logs (never blocks) requests from the
 * documentation-only ranges of RFC 5737, which no real client uses, on the
 * Authentication API only. A rule that could match the test runner would
 * lock every later test out of the tenant.
 */
const logRange = (cidr: string) => ({
  action: { log: true },
  match: { ipv4Cidrs: [cidr] },
  scope: "authentication",
});

const waitUntilGone = (aclId: string) =>
  auth0.getNetworkAcl({ id: aclId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NetworkAclNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider.skipIf(entitled)(
  "a tenant without Tenant ACL Management fails with NetworkAclNotEntitled",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(
          Auth0.NetworkAcl("LogDocRange", {
            description: "probe",
            rule: logRange("192.0.2.0/24"),
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "NetworkAclNotEntitled" });
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!entitled)(
  "create a logging ACL on a documentation range, update it, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Auth0.NetworkAcl("LogDocRange", {
          description: "first",
          priority: 90,
          rule: logRange("192.0.2.0/24"),
        }),
      );
      const { aclId } = first;
      expect(Auth0.hasPhysicalNameShape(first.description.split(" ")[0])).toBe(true);
      expect(first.description.endsWith(" first")).toBe(true);
      expect(first.active).toBe(true);

      const fetched = yield* auth0.getNetworkAcl({ id: aclId });
      expect(fetched.description).toEqual(first.description);
      expect(fetched.priority).toEqual(90);
      expect(fetched.rule?.action.log).toBe(true);
      expect(fetched.rule?.match?.ipv4_cidrs).toEqual(["192.0.2.0/24"]);

      // Update in place: another documentation range, description, priority.
      const second = yield* stack.deploy(
        Auth0.NetworkAcl("LogDocRange", {
          description: "second",
          priority: 91,
          active: false,
          rule: logRange("198.51.100.0/24"),
        }),
      );
      expect(second.aclId).toEqual(aclId);
      const refetched = yield* auth0.getNetworkAcl({ id: aclId });
      expect(refetched.description?.endsWith(" second")).toBe(true);
      expect(refetched.priority).toEqual(91);
      expect(refetched.active).toBe(false);
      expect(refetched.rule?.match?.ipv4_cidrs).toEqual(["198.51.100.0/24"]);

      const provider = yield* Provider.findProvider(Auth0.NetworkAcl);
      const listed = yield* provider.list();
      expect(listed.some((acl) => acl.aclId === aclId)).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(aclId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
