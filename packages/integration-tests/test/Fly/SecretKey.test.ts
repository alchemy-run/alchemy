import * as Fly from "@alchemy.run/fly";
import { expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import { OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Deterministic HMAC material. Never logged.
const HMAC_A = Redacted.make<ReadonlyArray<number>>(
  Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256),
);
const HMAC_B = Redacted.make<ReadonlyArray<number>>(
  Array.from({ length: 32 }, (_, i) => (i * 11 + 5) % 256),
);

const waitUntilGone = (appName: string, secretName: string) =>
  machines
    .getSecretKey({
      app_name: appName,
      secret_name: secretName,
    })
    .pipe(
      Effect.as("found" as const),
      Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
      Effect.repeat({
        schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
        until: (status) => status === "gone",
        times: 10,
      }),
    );

const waitAppGone = (appName: string) =>
  machines.getApp({ app_name: appName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/**
 * Ungated probe: hit listSecretKeys without KMS entitlement so the
 * distilled tag stays pinned. A missing app is `NotFound` when the token
 * can use KMS; otherwise the typed entitlement tag is asserted.
 */
// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("SecretKey", () => {
  test.provider(
    "listSecretKeys probe asserts a typed tag",
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          machines.listSecretKeys({
            app_name: "alchemy-kms-probe-missing",
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(["NotFound", "Forbidden"]).toContain(result.failure._tag);
        }
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:machine", "provider:fly:secretkey", "live"],
      timeout: 90_000,
    },
  );

  test.provider(
    "create, update, and delete a secret key",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            const key = yield* Fly.SecretKey("Signing", {
              app,
              type: "hs256",
              value: HMAC_A,
            });
            return { app, key };
          }),
        );
        yield* expectFound(
          Fly.SecretKey.lookup({ appName: created.key.appName, name: created.key.name }),
          created.key,
        );

        expect(created.key.appName).toEqual(created.app.appName);
        expect(created.key.name).toEqual(expect.any(String));
        expect(created.key.name.length).toBeGreaterThan(0);
        expect(created.key.type).toEqual("hs256");
        // Initial create writes once via setSecretKey rather than double-POSTing.
        expect(created.key.updatedAt).toEqual(created.key.createdAt);

        const fetched = yield* machines.getSecretKey({
          app_name: created.key.appName,
          secret_name: created.key.name,
        });
        expect(fetched.name).toEqual(created.key.name);
        expect(fetched.type).toEqual("hs256");

        const updated = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            const key = yield* Fly.SecretKey("Signing", {
              app,
              type: "hs256",
              value: HMAC_B,
            });
            return { app, key };
          }),
        );

        expect(updated.key.appName).toEqual(created.key.appName);
        expect(updated.key.name).toEqual(created.key.name);
        expect(updated.key.type).toEqual("hs256");

        const refetched = yield* machines.getSecretKey({
          app_name: updated.key.appName,
          secret_name: updated.key.name,
        });
        expect(refetched.name).toEqual(updated.key.name);

        yield* stack.destroy();

        const keyGone = yield* waitUntilGone(created.key.appName, created.key.name);
        expect(keyGone).toEqual("gone");
        const appGone = yield* waitAppGone(created.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:secretkey",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "generate a nacl_sign key",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            const key = yield* Fly.SecretKey("Generated", {
              app,
              type: "nacl_sign",
            });
            return { app, key };
          }),
        );

        expect(created.key.type).toEqual("nacl_sign");
        expect(created.key.publicKey).toEqual(expect.any(String));

        const fetched = yield* machines.getSecretKey({
          app_name: created.key.appName,
          secret_name: created.key.name,
        });
        expect(fetched.type).toEqual("nacl_sign");
        expect(fetched.public_key).toEqual(created.key.publicKey);

        yield* stack.destroy();

        const gone = yield* waitUntilGone(created.key.appName, created.key.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:secretkey",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "replace when name changes",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            const key = yield* Fly.SecretKey("ReplaceKey", {
              app,
              type: "nacl_sign",
            });
            return { app, key };
          }),
        );

        const nextName =
          created.key.name.slice(0, -1) + (created.key.name.endsWith("z") ? "y" : "z");

        const replaced = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            const key = yield* Fly.SecretKey("ReplaceKey", {
              app,
              name: nextName,
              type: "nacl_sign",
            });
            return { app, key };
          }),
        );

        expect(replaced.key.name).toEqual(nextName);
        expect(replaced.key.name).not.toEqual(created.key.name);
        expect(replaced.key.appName).toEqual(created.key.appName);

        const fetched = yield* machines.getSecretKey({
          app_name: replaced.key.appName,
          secret_name: replaced.key.name,
        });
        expect(fetched.name).toEqual(replaced.key.name);

        const oldGone = yield* waitUntilGone(created.key.appName, created.key.name);
        expect(oldGone).toEqual("gone");

        yield* stack.destroy();

        const gone = yield* waitUntilGone(replaced.key.appName, replaced.key.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:secretkey",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "list enumerates the deployed secret key",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("Site");
            const key = yield* Fly.SecretKey("ListKey", {
              app,
              type: "nacl_sign",
            });
            return { app, key };
          }),
        );

        const provider = yield* Provider.findProvider(Fly.SecretKey);
        const all = yield* provider.list();
        const found = all.find(
          (key) => key.appName === deployed.key.appName && key.name === deployed.key.name,
        );
        expect(found).toBeDefined();
        expect(found?.type).toEqual(deployed.key.type);

        // Delete the parent App out-of-band so destroy hits a real NotFound on
        // deleteSecretKey (Fly's DELETE on a missing key in a live App returns 200).
        yield* Fly.deleteApp(deployed.app.appName);

        yield* stack.destroy();

        const gone = yield* waitUntilGone(deployed.key.appName, deployed.key.name);
        expect(gone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:secretkey",
        "live",
      ],
      timeout: 120_000,
    },
  );

  test.provider(
    "replaces an explicit-name key on type change without adopt and refuses foreign keys",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const keyName = "explicit_type_replace_key";
        const created = yield* stack.deploy(
          Effect.gen(function* () {
            const app = yield* Fly.App("TypeReplaceSite");
            const key = yield* Fly.SecretKey("ExplicitKey", {
              app,
              name: keyName,
              type: "hs256",
              value: HMAC_A,
            });
            return { app, key };
          }),
        );
        expect(created.key.name).toEqual(keyName);
        expect(created.key.type).toEqual("hs256");

        const replaceProgram = Effect.gen(function* () {
          const app = yield* Fly.App("TypeReplaceSite");
          const key = yield* Fly.SecretKey("ExplicitKey", {
            app,
            name: keyName,
            type: "nacl_sign",
          });
          return { app, key };
        });

        const plan = yield* stack.plan(replaceProgram);
        const replaceNode = plan.resources.ExplicitKey;
        expect(replaceNode?.action).toEqual("replace");
        if (replaceNode?.action === "replace") {
          expect(replaceNode.deleteFirst).toBe(true);
        }

        const replaced = yield* stack.deploy(replaceProgram);
        expect(replaced.key.name).toEqual(keyName);
        expect(replaced.key.type).toEqual("nacl_sign");
        expect(replaced.key.publicKey).toEqual(expect.any(String));

        // A foreign explicit-name key on the same App must still be refused.
        const foreignName = "foreign_existing_key";
        yield* machines.generateSecretKey({
          app_name: created.app.appName,
          secret_name: foreignName,
          type: "nacl_sign",
        });

        const refused = yield* Effect.result(
          stack.deploy(
            Effect.gen(function* () {
              const app = yield* Fly.App("TypeReplaceSite");
              const key = yield* Fly.SecretKey("ExplicitKey", {
                app,
                name: keyName,
                type: "nacl_sign",
              });
              const foreign = yield* Fly.SecretKey("ForeignKey", {
                app,
                name: foreignName,
                type: "nacl_sign",
              });
              return { app, key, foreign };
            }),
          ),
        );
        expect(Result.isFailure(refused)).toBe(true);
        if (Result.isFailure(refused)) {
          expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);
        }

        yield* stack.destroy();
        expect(yield* waitAppGone(created.app.appName)).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: ["provider:fly", "provider:fly:app", "provider:fly:secretkey", "live"],
      timeout: 120_000,
    },
  );
});
