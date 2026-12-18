import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];

// RBAC groups take an Admin API key with the RBAC scopes. A key with
// `api:admin` alone is refused with `MissingScopes` (the probe below), and
// an OAuth `org:admin` token is not accepted at all: the API answers 401
// "x-api-key header is required" (seen 2026-12-18).
const scoped = !!process.env.ANTHROPIC_TEST_RBAC;

/** A member of the organization who is not an admin, the same one on every run. */
const someMember = organizations.listUsers.items({}).pipe(
  Stream.filter((user) => user.role !== "admin"),
  Stream.runCollect,
  Effect.map((users) => Array.from(users).sort((a, b) => a.id.localeCompare(b.id))[0]),
  Anthropic.asAdmin,
);

test.provider.skipIf(!scoped)(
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
        .pipe(Stream.runCollect, Anthropic.asAdmin);
      expect(Array.from(members).map((member) => member.user_id)).toEqual([user.id]);

      const plan = yield* stack.plan(program({ members: [user.id] }));
      expect(plan.resources.Team?.action).toBe("noop");

      // A new name and no members update the same group in place.
      const renamed = yield* stack.deploy(program({ name: `${stack.stage}-team` }));
      expect(renamed.rbacGroupId).toBe(group.rbacGroupId);
      expect(renamed.members).toEqual([]);
      const observed = yield* organizations
        .getRbacGroup({ rbac_group_id: group.rbacGroupId })
        .pipe(Anthropic.asAdmin);
      expect(observed.name).toBe(`${stack.stage}-team`);

      yield* stack.destroy();
      const gone = yield* organizations.getRbacGroup({ rbac_group_id: group.rbacGroupId }).pipe(
        Effect.as(false),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
        Anthropic.asAdmin,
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
