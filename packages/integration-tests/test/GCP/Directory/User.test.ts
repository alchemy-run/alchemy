import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import { State } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  getUserWhen,
  getUserWhenVisible,
  logLevel,
  runLifecycle,
  userEmail,
  waitUntilUserGone,
} from "./common.ts";

const { test } = Test.make({ providers: GCP.providers() });

const password = Redacted.make("Alchemy-Directory-Test-Password-1");

// The testing profile mints cloud-platform tokens without a delegation
// subject, which the Directory API refuses. This pins that refusal as a
// typed error, so the gated lifecycle below fails loudly rather than
// silently once an account with domain-wide delegation runs it.
test.provider.skipIf(runLifecycle)(
  "a cloud-platform token is refused with a typed error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const error = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* GCP.Directory.User("Probe", {
              primaryEmail: userEmail(`alchemy-dir-probe-${stack.stage}`),
              givenName: "Probe",
              familyName: "User",
              password,
            });
          }),
        )
        .pipe(Effect.flip);
      expect(error._tag).toEqual("Forbidden");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:gcp", "provider:gcp:directory", "live"],
    timeout: 120_000,
  },
);

test.provider.skipIf(!runLifecycle)(
  "create, rename, update, and delete a user",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const email = userEmail(`alchemy-dir-user-${stack.stage}`);
      const renamed = userEmail(`alchemy-dir-user-renamed-${stack.stage}`);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Directory.User("Ada", {
            primaryEmail: email,
            givenName: "Ada",
            familyName: "Lovelace",
            password,
            changePasswordAtNextLogin: true,
            includeInGlobalAddressList: false,
          });
        }),
      );

      expect(created.primaryEmail).toEqual(email);
      expect(created.givenName).toEqual("Ada");
      expect(created.familyName).toEqual("Lovelace");
      expect(created.userId.length).toBeGreaterThan(0);
      expect(created.customerId.length).toBeGreaterThan(0);
      expect(created.isAdmin).toEqual(false);

      const fetched = yield* getUserWhenVisible(created.userId);
      expect(fetched.primaryEmail).toEqual(email);
      expect(fetched.includeInGlobalAddressList).toEqual(false);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Directory.User("Ada", {
            primaryEmail: renamed,
            givenName: "Ada",
            familyName: "King",
            suspended: true,
          });
        }),
      );

      expect(updated.userId).toEqual(created.userId);
      expect(updated.primaryEmail).toEqual(renamed);
      expect(updated.familyName).toEqual("King");
      expect(updated.suspended).toEqual(true);

      const refetched = yield* getUserWhen(
        created.userId,
        (user) =>
          user.primaryEmail === renamed &&
          user.name?.familyName === "King" &&
          user.suspended === true,
      );
      expect(refetched.primaryEmail).toEqual(renamed);
      expect(refetched.name?.familyName).toEqual("King");
      expect(refetched.suspended).toEqual(true);
      expect(refetched.includeInGlobalAddressList).toEqual(false);

      yield* stack.destroy();

      const gone = yield* waitUntilUserGone(created.userId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:gcp", "provider:gcp:directory", "live"],
    timeout: 180_000,
  },
);

test.provider.skipIf(!runLifecycle)(
  "adopt an existing user without changing it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const email = userEmail(`alchemy-dir-adopt-${stack.stage}`);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Directory.User("Grace", {
            primaryEmail: email,
            givenName: "Grace",
            familyName: "Hopper",
            password,
          });
        }),
      );
      const before = yield* getUserWhenVisible(created.userId);

      yield* Effect.gen(function* () {
        const state = yield* yield* State;
        yield* state.delete({ stack: stack.name, stage: stack.stage, fqn: "Grace" });
      }).pipe(Effect.provide(stack.state));

      const user = Effect.gen(function* () {
        return yield* GCP.Directory.User("Grace", {
          primaryEmail: email,
          givenName: "Grace",
          familyName: "Hopper",
        });
      });
      const error = yield* stack.plan(user).pipe(Effect.flip);
      expect(error._tag).toEqual("OwnedBySomeoneElse");

      const adopted = yield* stack.deploy(user.pipe(adopt(true)));

      expect(adopted.userId).toEqual(created.userId);
      expect(adopted.primaryEmail).toEqual(email);

      const after = yield* getUserWhenVisible(adopted.userId);
      expect(after.etag).toEqual(before.etag);

      yield* stack.destroy();

      const gone = yield* waitUntilUserGone(adopted.userId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: ["provider:gcp", "provider:gcp:directory", "live"],
    timeout: 180_000,
  },
);
