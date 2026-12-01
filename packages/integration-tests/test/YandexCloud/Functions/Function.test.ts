import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as iam from "@distilled.cloud/yandex-cloud/iam_service_account";
import * as lockbox from "@distilled.cloud/yandex-cloud/lockbox_secret";
import * as functions from "@distilled.cloud/yandex-cloud/serverless_functions_function";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import EffectFunction from "./fixtures/effect-function.ts";

const { test } = Test.make({ providers: YandexCloud.providers() });

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:functions", "live"];

const asyncMain = new URL("./fixtures/async-function.ts", import.meta.url).pathname;

/** Retry a call while a fresh function or version starts serving. */
const retrying = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));

const ok = (response: { status: number }) =>
  response.status === 200 ? Effect.void : Effect.fail(new Error(`HTTP ${response.status}`));

const functionGone = (functionId: string) =>
  functions.getFunction({ functionId }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

const accountGone = (serviceAccountId: string) =>
  iam.getServiceAccount({ serviceAccountId }).pipe(
    Effect.as(false),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
  );

test.provider(
  "an Effect handler and an async handler serve HTTP, redeploy, and destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const declare = (greeting: string) =>
        Effect.gen(function* () {
          const ambient = yield* ConfigProvider.ConfigProvider;
          const effectFn = yield* EffectFunction.pipe(
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.orElse(
                ConfigProvider.fromUnknown({ GREETING: "hello from an effect" }),
                ambient,
              ),
            ),
          );
          const asyncFn = yield* YandexCloud.Functions.Function("AsyncFunction", {
            main: asyncMain,
            isExternal: true,
            public: true,
            env: { GREETING: greeting },
          });
          return {
            effectUrl: effectFn.url,
            asyncUrl: asyncFn.url,
            asyncId: asyncFn.functionId,
            asyncVersion: asyncFn.versionId,
            asyncAccount: asyncFn.serviceAccountId,
            effectId: effectFn.functionId,
          };
        });

      const deployed = yield* stack.deploy(declare("hi"));
      const client = yield* HttpClient.HttpClient;

      const effectBody = (yield* retrying(
        client
          .execute(
            HttpClientRequest.post(`${deployed.effectUrl}?name=ann`).pipe(
              HttpClientRequest.bodyText("ping", "text/plain"),
            ),
          )
          .pipe(
            Effect.tap(ok),
            Effect.flatMap((r) => r.json),
          ),
      )) as { greeting: string; method: string; name: string; body: string };
      expect(effectBody).toEqual({
        greeting: "hello from an effect",
        method: "POST",
        name: "ann",
        body: "ping",
      });

      const asyncText = yield* retrying(
        client.get(`${deployed.asyncUrl}?name=bob`).pipe(
          Effect.tap(ok),
          Effect.flatMap((r) => r.text),
        ),
      );
      expect(asyncText).toEqual("hi bob");

      // The function runs as a service account Alchemy created for it.
      const version = yield* functions.getVersionByTag({
        functionId: deployed.asyncId,
        tag: "$latest",
      });
      expect(version.serviceAccountId).toBe(deployed.asyncAccount);
      expect(version.runtime).toBe("nodejs22");

      // A new environment value deploys a new version of the same function.
      const redeployed = yield* stack.deploy(declare("hey"));
      expect(redeployed.asyncId).toBe(deployed.asyncId);
      expect(redeployed.asyncVersion).not.toBe(deployed.asyncVersion);
      const after = yield* retrying(
        client.get(`${deployed.asyncUrl}?name=bob`).pipe(
          Effect.tap(ok),
          Effect.flatMap((r) => r.text),
          Effect.filterOrFail(
            (text) => text.startsWith("hey"),
            () => new Error("stale"),
          ),
        ),
      );
      expect(after).toEqual("hey bob");

      // An unchanged redeploy makes no new version.
      const unchanged = yield* stack.deploy(declare("hey"));
      expect(unchanged.asyncVersion).toBe(redeployed.asyncVersion);

      yield* stack.destroy();
      expect(yield* functionGone(deployed.asyncId)).toBe(true);
      expect(yield* functionGone(deployed.effectId)).toBe(true);
      expect(yield* accountGone(deployed.asyncAccount)).toBe(true);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a private function refuses calls without an IAM token",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fn = yield* stack.deploy(
        YandexCloud.Functions.Function("PrivateFunction", {
          main: asyncMain,
          isExternal: true,
          env: { GREETING: "secret" },
        }),
      );
      const client = yield* HttpClient.HttpClient;
      const status = yield* retrying(
        client.get(fn.url).pipe(
          Effect.map((r) => r.status),
          Effect.filterOrFail(
            (code) => code !== 404 && code < 500,
            () => new Error("not ready"),
          ),
        ),
      );
      expect(status).toBe(403);

      yield* stack.destroy();
      expect(yield* functionGone(fn.functionId)).toBe(true);
    }),
  { tags, timeout: 180_000 },
);

// Lockbox is not in the free tier: run with YANDEX_CLOUD_TEST_LOCKBOX=1.
test.provider.skipIf(!process.env.YANDEX_CLOUD_TEST_LOCKBOX)(
  "secretEnv lockbox keeps Redacted values out of the version's environment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const fn = yield* stack.deploy(
        YandexCloud.Functions.Function("LockboxFunction", {
          main: asyncMain,
          isExternal: true,
          public: true,
          env: { GREETING: "hi", SECRET: Redacted.make("s3cr3t") },
        }),
      );
      const version = yield* functions.getVersionByTag({
        functionId: fn.functionId,
        tag: "$latest",
      });
      expect(version.environment?.SECRET).toBeUndefined();
      expect((version.secrets ?? []).map((secret) => secret.environmentVariable)).toEqual([
        "SECRET",
      ]);

      const client = yield* HttpClient.HttpClient;
      const text = yield* retrying(
        client.get(`${fn.url}?name=cy`).pipe(
          Effect.tap(ok),
          Effect.flatMap((r) => r.text),
        ),
      );
      expect(text).toEqual("hi cy secret=s3cr3t");

      yield* stack.destroy();
      expect(yield* functionGone(fn.functionId)).toBe(true);
      const secrets = yield* lockbox.listSecrets({ folderId: fn.folderId });
      expect(
        (secrets.secrets ?? []).some((secret) => secret.name === `alchemy-fn-${fn.functionId}`),
      ).toBe(false);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a first deploy that fails part-way leaves no function or service account behind",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { folderId } = yield* YandexCloud.YandexCloudEnvironment.current;
      // Deterministic per user and stage, so the check below finds exactly this run's leftovers.
      const name =
        `alchemy-it-failed-${stack.stage.toLowerCase().replace(/[^a-z0-9]/g, "-")}`.slice(0, 63);
      // 1 MB of memory is refused when the version is created: after the
      // function and its service account already exist.
      const error = yield* stack
        .deploy(
          YandexCloud.Functions.Function("FailedFunction", {
            name,
            main: asyncMain,
            isExternal: true,
            memory: 1,
          }),
        )
        .pipe(Effect.flip);
      expect(error).toBeDefined();

      const functionsLeft = yield* functions.listFunctions({ folderId, filter: `name="${name}"` });
      expect(functionsLeft.functions ?? []).toEqual([]);
      const accountsLeft = yield* iam.listServiceAccounts({ folderId, filter: `name="${name}"` });
      expect(accountsLeft.serviceAccounts ?? []).toEqual([]);

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
