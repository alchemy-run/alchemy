import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// RBAC groups, telemetry destinations, organization webhooks and MCP
// tunnels take an OAuth access token with the `org:admin` scope, from a
// browser sign-in (`ant auth login --admin`). These lifecycles run when one
// is in the profile or in ANTHROPIC_AUTH_TOKEN. What each answers to an API
// key is pinned in WorkloadIdentity.test.ts, which runs everywhere.
const oauth = !!process.env.ANTHROPIC_TEST_OAUTH;

/** A member of the organization who is not an admin, the same one on every run. */
const someMember = organizations.listUsers.items({}).pipe(
  Stream.filter((user) => user.role !== "admin"),
  Stream.runCollect,
  Effect.map((users) => Array.from(users).sort((a, b) => a.id.localeCompare(b.id))[0]),
  Anthropic.asAdmin,
);

test.provider.skipIf(!oauth)(
  "create a group, rename it, change its members, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const user = yield* someMember;

      const program = (props: Anthropic.RbacGroupProps) =>
        Effect.gen(function* () {
          return yield* Anthropic.RbacGroup("Team", props);
        });

      const group = yield* stack.deploy(program({ members: [user.id] }));
      expect(group.members).toEqual([user.id]);
      const members = yield* organizations.listRbacGroupMembers
        .items({ rbac_group_id: group.rbacGroupId })
        .pipe(Stream.runCollect, Anthropic.asOAuth);
      expect(Array.from(members).map((member) => member.user_id)).toEqual([user.id]);

      const plan = yield* stack.plan(program({ members: [user.id] }));
      expect(plan.resources.Team?.action).toBe("noop");

      // A new name and no members update the same group in place.
      const renamed = yield* stack.deploy(program({ name: `${stack.stage}-team` }));
      expect(renamed.rbacGroupId).toBe(group.rbacGroupId);
      expect(renamed.members).toEqual([]);
      const observed = yield* organizations
        .getRbacGroup({ rbac_group_id: group.rbacGroupId })
        .pipe(Anthropic.asOAuth);
      expect(observed.name).toBe(`${stack.stage}-team`);

      yield* stack.destroy();
      const gone = yield* organizations.getRbacGroup({ rbac_group_id: group.rbacGroupId }).pipe(
        Effect.as(false),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
        Anthropic.asOAuth,
      );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

// Runs everywhere: a key with `api:admin` alone may not read groups.
test.provider(
  "RBAC groups are refused to an Admin API key with the typed MissingScopes",
  () =>
    Effect.gen(function* () {
      const refused = yield* organizations.listRbacGroups({}).pipe(
        Effect.as("listed"),
        Effect.catchTag("MissingScopes", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(refused).toBe("MissingScopes");
    }),
  { tags, timeout: 60_000 },
);
