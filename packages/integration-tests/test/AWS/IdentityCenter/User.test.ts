import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as identitystore from "@distilled.cloud/aws/identitystore";
import * as ssoAdmin from "@distilled.cloud/aws/sso-admin";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: AWS.providers() });

// Identity Center needs an enabled instance, and the testing account is an
// organization management account where `CreateInstance` fails with a typed
// ValidationException ("Organization management account is not allowed to
// perform the operation."). Gate the live cases behind
// ALCHEMY_TEST_IDENTITY_CENTER=1 so an entitled account runs them unchanged.
const SKIP_IDENTITY_CENTER = !process.env.ALCHEMY_TEST_IDENTITY_CENTER;

// Identity Center is an account singleton: every live case shares the
// instance, so they hold one exclusive label and never run concurrently.
const live = {
  tags: ["provider:aws", "provider:aws:identitycenter", "live"],
  exclusive: "aws:identity-center",
  timeout: 300_000,
};

describe.sequential("User", live, () => {
  test.provider.skipIf(SKIP_IDENTITY_CENTER)(
    "creates, updates, renames and deletes a user without replacing it in the same store",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const userName = `alchemy-person-${stack.stage}@example.com`;
        const person = (props: Partial<AWS.IdentityCenter.UserProps> = {}) =>
          AWS.IdentityCenter.User("Person", {
            userName: Redacted.make(userName),
            displayName: Redacted.make("Alice Example"),
            name: {
              givenName: Redacted.make("Alice"),
              familyName: Redacted.make("Example"),
              middleName: Redacted.make("Marie"),
            },
            emails: [{ value: Redacted.make(userName), type: "work", primary: true }],
            ...props,
          });

        const created = yield* stack.deploy(person());
        expect(reveal(created.userName)).toBe(userName);
        const found = yield* identitystore.getUserId({
          IdentityStoreId: created.identityStoreId,
          AlternateIdentifier: {
            UniqueAttribute: { AttributePath: "userName", AttributeValue: userName },
          },
        });
        expect(found.UserId).toBe(created.userId);

        const renamed = `${userName}.renamed`;
        const desired = {
          userName: Redacted.make(renamed),
          displayName: Redacted.make("Alice Updated"),
          name: { givenName: Redacted.make("Alicia"), familyName: Redacted.make("Example") },
          emails: undefined,
        };
        const updated = yield* stack.deploy(person(desired));
        expect(updated.userId).toBe(created.userId);
        const observed = yield* identitystore.describeUser({
          IdentityStoreId: created.identityStoreId,
          UserId: created.userId,
        });
        expect(reveal(observed.UserName)).toBe(renamed);
        expect(reveal(observed.DisplayName)).toBe("Alice Updated");
        expect(reveal(observed.Name?.GivenName)).toBe("Alicia");
        expect(reveal(observed.Name?.MiddleName)).toBe("Marie");
        expect(observed.Emails ?? []).toEqual([]);

        // Explicitly pinning, spelling as an ARN, or dropping a selector
        // must not replace the user and then delete the same physical ID.
        for (const identityStoreId of [
          created.identityStoreId,
          `arn:aws:identitystore::000000000000:identitystore/${created.identityStoreId}`,
          undefined,
        ]) {
          const pinned = person({ ...desired, identityStoreId });
          const plan = yield* stack.plan(pinned);
          expect(plan.resources.Person?.action).toBe("update");
          const user = yield* stack.deploy(pinned);
          expect(user.userId).toBe(created.userId);
          expect(user.identityStoreId).toBe(created.identityStoreId);
          yield* identitystore.describeUser({
            IdentityStoreId: created.identityStoreId,
            UserId: created.userId,
          });
        }

        // A new dependency's store is unresolved while planning, even
        // though it resolves to the same physical store on deployment.
        const fromDependency = Effect.gen(function* () {
          const group = yield* AWS.IdentityCenter.Group("StoreSelector", {
            displayName: Redacted.make(`alchemy-store-selector-${stack.stage}`),
          });
          return yield* AWS.IdentityCenter.User("Person", {
            ...desired,
            identityStoreId: group.identityStoreId,
          });
        });
        const unresolved = yield* stack.plan(fromDependency);
        expect(unresolved.resources.Person?.action).toBe("update");
        const selected = yield* stack.deploy(fromDependency);
        expect(selected.userId).toBe(created.userId);
        yield* identitystore.describeUser({
          IdentityStoreId: created.identityStoreId,
          UserId: created.userId,
        });
        const redeployed = yield* stack.deploy(person(desired));
        expect(redeployed.userId).toBe(created.userId);
        const unchanged = yield* stack.plan(person(desired));
        expect(unchanged.resources.Person?.action).toBe("noop");

        yield* stack.destroy();
        const missing = yield* identitystore
          .describeUser({ IdentityStoreId: created.identityStoreId, UserId: created.userId })
          .pipe(Effect.flip);
        expect(missing).toMatchObject({ _tag: "ResourceNotFoundException" });
      }),
  );

  test.provider.skipIf(SKIP_IDENTITY_CENTER)(
    "requires explicit adoption of an existing user and converges its attributes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const instances = yield* ssoAdmin.listInstances({});
        const identityStoreId = instances.Instances![0]!.IdentityStoreId!;
        const userName = `alchemy-adopt-person-${stack.stage}@example.com`;
        const foreign = yield* identitystore.createUser({
          IdentityStoreId: identityStoreId,
          UserName: Redacted.make(userName),
          DisplayName: Redacted.make("Outside Alchemy"),
          Name: { GivenName: Redacted.make("Old"), FamilyName: Redacted.make("Person") },
        });
        const person = AWS.IdentityCenter.User("Person", {
          identityStoreId,
          userName: Redacted.make(userName),
          displayName: Redacted.make("Adopted Person"),
          name: { givenName: Redacted.make("New"), familyName: Redacted.make("Person") },
        });

        const refused = yield* stack.deploy(person).pipe(Effect.flip);
        expect(refused).toMatchObject({ _tag: "OwnedBySomeoneElse" });
        const preserved = yield* identitystore.describeUser({
          IdentityStoreId: identityStoreId,
          UserId: foreign.UserId,
        });
        expect(reveal(preserved.DisplayName)).toBe("Outside Alchemy");

        const adopted = yield* stack.deploy(person.pipe(adopt(true)));
        expect(adopted.userId).toBe(foreign.UserId);
        const observed = yield* identitystore.describeUser({
          IdentityStoreId: identityStoreId,
          UserId: foreign.UserId,
        });
        expect(reveal(observed.DisplayName)).toBe("Adopted Person");
        expect(reveal(observed.Name?.GivenName)).toBe("New");

        // A different user taking the owned user's name is not ours.
        yield* identitystore.deleteUser({
          IdentityStoreId: identityStoreId,
          UserId: adopted.userId,
        });
        const replacement = yield* identitystore.createUser({
          IdentityStoreId: identityStoreId,
          UserName: Redacted.make(userName),
          DisplayName: Redacted.make("Another Person"),
          Name: { GivenName: Redacted.make("Another"), FamilyName: Redacted.make("Person") },
        });
        const changed = AWS.IdentityCenter.User("Person", {
          identityStoreId,
          userName: Redacted.make(userName),
          displayName: Redacted.make("Explicitly Adopted Again"),
          name: { givenName: Redacted.make("New"), familyName: Redacted.make("Person") },
        });
        const refusedReplacement = yield* stack.deploy(changed).pipe(Effect.flip);
        expect(refusedReplacement).toMatchObject({ _tag: "OwnedBySomeoneElse" });
        const untouched = yield* identitystore.describeUser({
          IdentityStoreId: identityStoreId,
          UserId: replacement.UserId,
        });
        expect(reveal(untouched.DisplayName)).toBe("Another Person");
        const adoptedAgain = yield* stack.deploy(changed.pipe(adopt(true)));
        expect(adoptedAgain.userId).toBe(replacement.UserId);

        // A missing owned user is recreated; cached output is not proof
        // that the old user still exists. Destroy tolerates absence too.
        yield* identitystore.deleteUser({
          IdentityStoreId: identityStoreId,
          UserId: adoptedAgain.userId,
        });
        const recreated = yield* stack.deploy(
          AWS.IdentityCenter.User("Person", {
            identityStoreId,
            userName: Redacted.make(userName),
            displayName: Redacted.make("Recreated Person"),
            name: { givenName: Redacted.make("New"), familyName: Redacted.make("Person") },
          }),
        );
        expect(recreated.userId).not.toBe(adoptedAgain.userId);
        yield* identitystore.deleteUser({
          IdentityStoreId: identityStoreId,
          UserId: recreated.userId,
        });
        yield* stack.destroy();
        const missing = yield* identitystore
          .getUserId({
            IdentityStoreId: identityStoreId,
            AlternateIdentifier: {
              UniqueAttribute: { AttributePath: "userName", AttributeValue: userName },
            },
          })
          .pipe(Effect.flip);
        expect(missing).toMatchObject({ _tag: "ResourceNotFoundException" });
      }),
  );

  test.provider.skipIf(SKIP_IDENTITY_CENTER)(
    "requires adoption when two new resources discover the same user",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const userName = `alchemy-shared-person-${stack.stage}@example.com`;
        const props = {
          userName: Redacted.make(userName),
          displayName: Redacted.make("First owner"),
          name: { givenName: Redacted.make("Shared"), familyName: Redacted.make("Person") },
        };
        const deployed = yield* stack
          .deploy(
            Effect.gen(function* () {
              const first = yield* AWS.IdentityCenter.User("First", props);
              const second = yield* AWS.IdentityCenter.User("Second", {
                ...props,
                displayName: Redacted.make("Other owner"),
              });
              return { first, second };
            }),
          )
          .pipe(Effect.result);

        const instances = yield* ssoAdmin.listInstances({});
        const identityStoreId = instances.Instances![0]!.IdentityStoreId!;
        const found = yield* identitystore.getUserId({
          IdentityStoreId: identityStoreId,
          AlternateIdentifier: {
            UniqueAttribute: { AttributePath: "userName", AttributeValue: userName },
          },
        });
        const preserved = yield* identitystore.describeUser({
          IdentityStoreId: identityStoreId,
          UserId: found.UserId,
        });
        yield* stack.destroy();

        expect(Result.isFailure(deployed)).toBe(true);
        if (Result.isFailure(deployed)) {
          expect(deployed.failure).toMatchObject({ _tag: "OwnedBySomeoneElse" });
          if (deployed.failure._tag === "OwnedBySomeoneElse") {
            expect(["First", "Second"]).toContain(deployed.failure.logicalId);
            expect(reveal(preserved.DisplayName)).toBe(
              deployed.failure.logicalId === "First" ? "Other owner" : "First owner",
            );
          }
        }
      }),
  );

  test.provider.skipIf(SKIP_IDENTITY_CENTER)(
    "updates dependents when a missing user is recreated",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const resources = (displayName: string) =>
          Effect.gen(function* () {
            const user = yield* AWS.IdentityCenter.User("Person", {
              userName: Redacted.make(`alchemy-dependent-person-${stack.stage}@example.com`),
              displayName: Redacted.make(displayName),
              name: { givenName: Redacted.make("Dependent"), familyName: Redacted.make("Person") },
            });
            const group = yield* AWS.IdentityCenter.Group("Dependent", {
              displayName: Output.map(user.userId, Redacted.make),
            });
            return { user, group };
          });
        const created = yield* stack.deploy(resources("Before deletion"));
        yield* identitystore.deleteUser({
          IdentityStoreId: created.user.identityStoreId,
          UserId: created.user.userId,
        });
        const recreated = yield* stack.deploy(resources("After deletion"));
        const observed = yield* identitystore.describeGroup({
          IdentityStoreId: recreated.group.identityStoreId,
          GroupId: recreated.group.groupId,
        });
        yield* stack.destroy();

        expect(recreated.user.userId).not.toBe(created.user.userId);
        expect(reveal(observed.DisplayName)).toBe(recreated.user.userId);
      }),
  );
});
