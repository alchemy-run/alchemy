import * as Fly from "@alchemy.run/fly";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Alchemy from "alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientError } from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import BindingsApi from "./fixtures/bindings-api.ts";
import {
  BoxKey,
  Marker,
  PLAINTEXT,
  PublicIp,
  SECRET_NAME,
  SignKey,
  Site,
} from "./fixtures/bindings-shared.ts";
import KmsOnlyApi, {
  KMS_ONLY_PLAINTEXT,
  KmsOnlyBoxKey,
  KmsOnlyIp,
  KmsOnlySignKey,
  KmsOnlySite,
} from "./fixtures/kms-only-api.ts";
import { flyApi } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: flyApi,
  providers: Fly.providers(),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

class NotReady extends Data.TaggedError("NotReady")<{
  status: number;
  body?: unknown;
}> {
  override get message() {
    return this.body === undefined
      ? `status ${this.status}`
      : `status ${this.status}: ${JSON.stringify(this.body)}`;
  }
}

const Stack = Alchemy.Stack(
  "FlyBindingsFixture",
  {
    providers: Fly.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const site = yield* Site;
    const secret = yield* Marker;
    const box = yield* BoxKey;
    const signing = yield* SignKey;
    const ip = yield* PublicIp;
    const api = yield* BindingsApi;
    return {
      appName: site.appName,
      machineId: api.machineId,
      secretName: secret.name,
      boxName: box.name,
      signName: signing.name,
      ip: ip.ip,
      url: api.url ?? `https://${site.appName}.fly.dev`,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 180_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  timeout: 120_000,
});

const retryTransient = {
  while: (e: NotReady | HttpClientError) =>
    e._tag === "NotReady" &&
    (e.status === 0 || e.status === 404 || e.status === 502 || e.status === 503),
  schedule: Schedule.spaced("2 seconds"),
  times: 8,
} as const;

/** Decode the body, turning any non-200 (or undecodable body) into `NotReady`. */
const readJson = (res: HttpClientResponse.HttpClientResponse): Effect.Effect<unknown, NotReady> =>
  res.json.pipe(
    Effect.catch(() => Effect.fail(new NotReady({ status: res.status }))),
    Effect.flatMap((body) =>
      res.status === 200
        ? Effect.succeed(body)
        : Effect.fail(new NotReady({ status: res.status, body })),
    ),
  );

const getJson = (path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(`${url}${path}`).pipe(
      Effect.timeoutOrElse({
        duration: "8 seconds",
        orElse: () => Effect.fail(new NotReady({ status: 0 })),
      }),
      Effect.flatMap(readJson),
      Effect.retry(retryTransient),
      Effect.timeout("45 seconds"),
    );
  });

const postJson = (path: string, body: unknown) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    return yield* HttpClient.execute(
      HttpClientRequest.post(`${url}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
    ).pipe(
      Effect.timeoutOrElse({
        duration: "8 seconds",
        orElse: () => Effect.fail(new NotReady({ status: 0 })),
      }),
      Effect.flatMap(readJson),
      Effect.retry(retryTransient),
      Effect.timeout("45 seconds"),
    );
  });

describe(
  "Fly Bindings",
  {
    tags: [
      "provider:fly",
      "provider:fly:app",
      "provider:fly:ipassignment",
      "provider:fly:secret",
      "provider:fly:secretkey",
      "provider:fly:service",
      "provider:fly:sprite",
      "live",
    ],
  },
  () => {
    test.provider(
      "fixture is reachable over fly.dev",
      () =>
        Effect.gen(function* () {
          const out = yield* stack;
          expect(out.url).toContain(".fly.dev");
          expect(out.ip).toEqual(expect.any(String));
          const body = (yield* getJson("/health")) as {
            ok: boolean;
            appName?: string;
            secretName?: string;
            hasFlySecretMarkerEnv?: boolean;
            tokenKind?: string;
          };
          expect(body.ok).toEqual(true);
          expect(body.appName).toEqual(out.appName);
          expect(body.secretName).toEqual(out.secretName);
          // Config unpacks the bound Redacted token to the raw FlyV1 macaroon.
          expect(body.tokenKind).toEqual("flyv1");
          expect(body.hasFlySecretMarkerEnv).toEqual(false);

          // Even on a shared App (`ownsApp === false`), bound tokens live in
          // scoped App secrets rather than plaintext Machine `config.env`.
          const machine = yield* machines.getMachine({
            app_name: out.appName,
            machine_id: out.machineId,
          });
          expect(machine.config?.env?.FLY_API_TOKEN).toBeUndefined();
          expect(machine.config?.env?.SPRITES_TOKEN).toBeUndefined();
          expect(machine.config?.processes?.[0]?.ignore_app_secrets).toBe(true);
          expect(machine.config?.processes?.[0]?.secrets).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ env_var: "FLY_API_TOKEN" }),
              expect.objectContaining({ env_var: "SPRITES_TOKEN" }),
            ]),
          );
        }).pipe(logLevel),
      { timeout: 120_000 },
    );

    describe("Exec", () => {
      test(
        "executes on a Sprite from the Service",
        Effect.gen(function* () {
          const body = (yield* getJson("/sprite")) as {
            stdout: string;
            exitCode: number;
          };
          expect(body.stdout.trim()).toEqual("sprite-runtime-binding");
          expect(body.exitCode).toEqual(0);
        }).pipe(logLevel),
        { timeout: 60_000 },
      );
    });

    describe("GetSecret", () => {
      test(
        "reads the App secret from the Service",
        Effect.gen(function* () {
          const out = yield* stack;
          const body = (yield* getJson("/secret")) as {
            ok: boolean;
            name: string;
            hasValue: boolean;
          };
          expect(body.ok).toEqual(true);
          expect(body.name).toEqual(out.secretName);
          expect(body.name).toEqual(SECRET_NAME);
          expect(body.hasValue).toEqual(true);
        }).pipe(logLevel),
        { timeout: 60_000 },
      );
    });

    describe("ListSecrets", () => {
      test(
        "lists secrets on the App from the Service",
        Effect.gen(function* () {
          const out = yield* stack;
          const body = (yield* getJson("/secrets")) as { names: string[] };
          expect(body.names).toContain(out.secretName);
        }).pipe(logLevel),
        { timeout: 60_000 },
      );
    });

    describe("WriteSecret", () => {
      test(
        "creates a secret from the Service",
        Effect.gen(function* () {
          const created = (yield* postJson("/secret", {
            name: "BINDING_CREATED",
            value: "from-fixture",
          })) as { ok: boolean; name: string };
          expect(created.ok).toEqual(true);
          const listed = (yield* getJson("/secrets")) as { names: string[] };
          expect(listed.names).toContain("BINDING_CREATED");
        }).pipe(logLevel),
        { timeout: 60_000 },
      );
    });

    describe("Encrypt", () => {
      test(
        "encrypts and decrypts on the Service",
        Effect.gen(function* () {
          const enc = (yield* postJson("/encrypt", { text: PLAINTEXT })) as {
            ciphertext: string;
          };
          expect(enc.ciphertext.length).toBeGreaterThan(0);
          const dec = (yield* postJson("/decrypt", {
            ciphertext: enc.ciphertext,
          })) as { text: string };
          expect(dec.text).toEqual(PLAINTEXT);
        }).pipe(logLevel),
        { timeout: 60_000 },
      );
    });

    describe("Sign", () => {
      test(
        "signs and verifies on the Service",
        Effect.gen(function* () {
          const signed = (yield* postJson("/sign", { text: PLAINTEXT })) as {
            signature: string;
          };
          expect(signed.signature.length).toBeGreaterThan(0);
          const checked = (yield* postJson("/verify", {
            text: PLAINTEXT,
            signature: signed.signature,
          })) as { valid: boolean };
          expect(checked.valid).toEqual(true);
        }).pipe(logLevel),
        { timeout: 60_000 },
      );
    });

    describe("KMS-only Service", () => {
      test.provider(
        "omits FLY_API_TOKEN and authenticates over /.fly/api",
        (kmsStack) =>
          Effect.gen(function* () {
            yield* kmsStack.destroy();

            const deployed = yield* kmsStack.deploy(
              Effect.gen(function* () {
                const site = yield* KmsOnlySite;
                const ip = yield* KmsOnlyIp;
                const box = yield* KmsOnlyBoxKey;
                const signing = yield* KmsOnlySignKey;
                const api = yield* KmsOnlyApi;
                return { site, ip, box, signing, api };
              }),
            );

            const machine = yield* machines.getMachine({
              app_name: deployed.site.appName,
              machine_id: deployed.api.machineId,
            });
            expect(machine.config?.env?.FLY_API_TOKEN).toBeUndefined();

            const listed = yield* machines.listSecrets({
              app_name: deployed.site.appName,
              show_secrets: false,
            });
            const secretNames = (listed.secrets ?? []).map((secret) => secret.name ?? "");
            expect(secretNames.some((name) => name.includes("FLY_API_TOKEN"))).toBe(false);

            const client = yield* HttpClient.HttpClient;
            const url = deployed.api.url ?? `https://${deployed.site.appName}.fly.dev`;
            const body = (yield* client.get(`${url}/kms`).pipe(
              Effect.timeoutOrElse({
                duration: "8 seconds",
                orElse: () => Effect.fail(new NotReady({ status: 0 })),
              }),
              Effect.flatMap(readJson),
              Effect.retry(retryTransient),
              Effect.timeout("60 seconds"),
            )) as {
              hasFlyApiToken: boolean;
              decrypted: string;
              valid: boolean;
            };
            expect(body.hasFlyApiToken).toBe(false);
            expect(body.decrypted).toEqual(KMS_ONLY_PLAINTEXT);
            expect(body.valid).toBe(true);

            yield* kmsStack.destroy();
          }).pipe(logLevel),
        { timeout: 240_000 },
      );
    });
  },
);
