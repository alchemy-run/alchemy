import * as GoogleWorkspace from "@alchemy.run/google-workspace";
import { delegated } from "@alchemy.run/google-workspace";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  logLevel,
  runLifecycle,
  testEmail,
  waitUntilGroupGone,
  waitUntilMemberGone,
  waitUntilUserGone,
} from "./common.ts";

const { test } = Test.make({ providers: GoogleWorkspace.providers() });

const password = Redacted.make("Alchemy-Directory-Test-Password-1");

test.provider.skipIf(!runLifecycle)(
  "add a user and a group to a group, change a role, then replace a member",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const groupEmail = testEmail("alchemy-members", stack.stage);
      const nestedEmail = testEmail("alchemy-members-nested", stack.stage);
      const userEmail = testEmail("alchemy-member-user", stack.stage);

      const program = (role: GoogleWorkspace.GroupMemberRole, nested: boolean) =>
        Effect.gen(function* () {
          const group = yield* GoogleWorkspace.Group("Parent", { email: groupEmail });
          const child = yield* GoogleWorkspace.Group("Child", { email: nestedEmail });
          const user = yield* GoogleWorkspace.User("Member", {
            primaryEmail: userEmail,
            givenName: "Grace",
            familyName: "Hopper",
            password,
          });
          const member = yield* GoogleWorkspace.GroupMember("Membership", {
            group: group.groupId,
            email: nested ? child.email : user.primaryEmail,
            role,
          });
          return { group, child, user, member };
        });

      const first = yield* stack.deploy(program("MEMBER", false));
      expect(first.member.email).toEqual(userEmail);
      expect(first.member.role).toEqual("MEMBER");
      expect(first.member.type).toEqual("USER");

      const promoted = yield* stack.deploy(program("MANAGER", false));
      expect(promoted.member.memberId).toEqual(first.member.memberId);
      const fetched = yield* directory
        .getMembers({ groupKey: first.group.groupId, memberKey: userEmail })
        .pipe(delegated("group"));
      expect(fetched.role).toEqual("MANAGER");

      const replaced = yield* stack.deploy(program("MEMBER", true));
      expect(replaced.member.email).toEqual(nestedEmail);
      expect(replaced.member.type).toEqual("GROUP");
      expect(yield* waitUntilMemberGone(first.group.groupId, userEmail)).toEqual("gone");

      yield* stack.destroy();

      expect(yield* waitUntilGroupGone(first.group.groupId)).toEqual("gone");
      expect(yield* waitUntilGroupGone(first.child.groupId)).toEqual("gone");
      expect(yield* waitUntilUserGone(first.user.userId)).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:google-workspace", "live"], timeout: 180_000 },
);
