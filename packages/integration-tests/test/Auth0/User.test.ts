import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { deployClientId } from "./deployClient.ts";
import { auth0Api } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:user", "live"];

/**
 * An email unique to this test and the user running it. The part before the
 * `@` holds at most 64 characters, so a long stage keeps its end, where a
 * worktree's name is.
 */
const emailOf = (label: string, stage: string) =>
  `${label}-${stage.replace(/[^a-zA-Z0-9]+/g, "-").slice(-48)}@example.com`.toLowerCase();

const waitUntilGone = (userId: string) =>
  auth0.getUser({ id: userId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/**
 * A database connection Auth0 lets the deploy create users on: Auth0 creates
 * a user only on a connection enabled for the application that calls the
 * Management API.
 */
const usersConnection = Effect.fn(function* (name?: string) {
  return yield* Auth0.Connection("Users", {
    name,
    strategy: "auth0",
    enabledClients: [yield* deployClientId],
  });
});

const user = (props: Omit<Auth0.UserProps, "connection">) =>
  Effect.gen(function* () {
    const users = yield* usersConnection();
    const user = yield* Auth0.User("Tester", { connection: users.name, ...props });
    return { users, user };
  });

test.provider(
  "create a user, update its email, profile and password, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const firstEmail = emailOf("user", stack.stage);
      const secondEmail = emailOf("user-renamed", stack.stage);

      const first = yield* stack.deploy(
        user({
          email: firstEmail,
          password: Redacted.make("Alchemy-test-password-1!"),
          name: "First Tester",
          userMetadata: { plan: "free", team: "qa" },
        }),
      );
      expect(first.user.userId).toMatch(/^auth0\|/);
      expect(first.user.email).toEqual(firstEmail);
      expect(first.user.connection).toEqual(first.users.name);
      expect(first.user.emailVerified).toBe(true);
      expect(first.user.userMetadata).toEqual({ plan: "free", team: "qa" });
      expect(first.user.passwordHash).toBeDefined();
      const created = yield* auth0.getUser({ id: first.user.userId });
      expect(created.name).toEqual("First Tester");
      expect(created.email_verified).toBe(true);
      expect(created.app_metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Tester");

      // Email, name, metadata and password change on the same user.
      const second = yield* stack.deploy(
        user({
          email: secondEmail,
          password: Redacted.make("Alchemy-test-password-2!"),
          name: "Second Tester",
          userMetadata: { plan: "pro" },
        }),
      );
      expect(second.user.userId).toEqual(first.user.userId);
      expect(second.user.email).toEqual(secondEmail);
      expect(second.user.passwordHash).not.toEqual(first.user.passwordHash);
      const updated = yield* auth0.getUser({ id: first.user.userId });
      expect(updated.email).toEqual(secondEmail);
      expect(updated.email_verified).toBe(true);
      expect(updated.name).toEqual("Second Tester");
      expect(updated.user_metadata).toEqual({ plan: "pro" });
      expect(updated.last_password_reset).toBeDefined();
      const resetAt = Redacted.value(updated.last_password_reset!);

      // Unchanged props leave the password alone.
      const third = yield* stack.deploy(
        user({
          email: secondEmail,
          password: Redacted.make("Alchemy-test-password-2!"),
          name: "Second Tester",
          userMetadata: { plan: "pro" },
        }),
      );
      expect(third.user.passwordHash).toEqual(second.user.passwordHash);
      const unchanged = yield* auth0.getUser({ id: first.user.userId });
      expect(Redacted.value(unchanged.last_password_reset!)).toEqual(resetAt);

      yield* expectFound(
        Auth0.User.lookup({ email: secondEmail, connection: third.users.name }),
        third.user,
        { ignore: ["userMetadata", "passwordHash"] },
      );

      // `list` finds the users carrying Alchemy's markers (search is
      // eventually consistent).
      const provider = yield* Provider.findProvider(Auth0.User);
      const listed = yield* provider.list().pipe(
        Effect.repeat({
          schedule: Schedule.spaced("3 seconds"),
          until: (users) => users.some((u) => u.userId === third.user.userId),
          times: 10,
        }),
      );
      expect(listed.some((u) => u.userId === third.user.userId)).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(first.user.userId)).toEqual("gone");
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "refuse a user the stack didn't create, then adopt it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const email = emailOf("user-adopt", stack.stage);
      const { users } = yield* stack.deploy(
        Effect.gen(function* () {
          const users = yield* usersConnection();
          return { users };
        }),
      );
      // Someone else's user, created out of band.
      const foreign = yield* auth0.createUser({
        connection: users.name,
        email,
        password: Redacted.make("Alchemy-foreign-password-1!"),
      });

      const program = (allowAdoption: boolean) =>
        Effect.gen(function* () {
          const users = yield* usersConnection();
          const user = yield* Auth0.User("Adopted", {
            connection: users.name,
            email,
            password: Redacted.make("Alchemy-adopted-password-1!"),
          }).pipe(adopt(allowAdoption));
          return { users, user };
        });

      const denied = yield* Effect.result(stack.deploy(program(false)));
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) expect(denied.failure).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.user.userId).toEqual(foreign.user_id);
      const fetched = yield* auth0.getUser({ id: foreign.user_id! });
      expect(fetched.app_metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Adopted");
      expect(fetched.email_verified).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(foreign.user_id!)).toEqual("gone");
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "replacing the connection moves the user to the new one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const email = emailOf("user-moved", stack.stage);
      const deployOn = (name: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const users = yield* usersConnection(name);
            const user = yield* Auth0.User("Moved", {
              connection: users.name,
              email,
              password: Redacted.make("Alchemy-moved-password-1!"),
            });
            return { users, user };
          }),
        );
      const name = (label: string) =>
        `alchemy-${label}-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(0, 34);

      const first = yield* deployOn(name("users-a"));
      const second = yield* deployOn(name("users-b"));
      expect(second.users.connectionId).not.toEqual(first.users.connectionId);
      expect(second.user.userId).not.toEqual(first.user.userId);
      expect(second.user.connection).toEqual(second.users.name);
      expect(yield* waitUntilGone(first.user.userId)).toEqual("gone");
      const moved = yield* auth0.getUser({ id: second.user.userId });
      expect(moved.email).toEqual(email);
      expect(moved.identities?.[0]?.connection).toEqual(second.users.name);

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.user.userId)).toEqual("gone");
    }),
  { tags, timeout: 180_000 },
);
