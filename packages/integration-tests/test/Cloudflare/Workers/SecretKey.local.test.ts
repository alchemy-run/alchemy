import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { formatPlanLines } from "alchemy/Cli/LoggingCli";
import * as State from "alchemy/State";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { secretKeyEnvWorker } from "./fixtures/secret-key/stack.ts";
import SecretKeyWorker from "./fixtures/secret-key/worker.ts";

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const logLevel = Effect.provideServiceEffect(
  MinimumLogLevel,
  Config.String("DEBUG").pipe(
    Config.withDefault(""),
    Effect.map((debug) => (debug ? "Debug" : "Info")),
  ),
);

class WorkerNotReady extends Data.TaggedError("WorkerNotReady")<{
  status: number;
}> {}

/**
 * `secret_key` bindings are lowered to workerd's native
 * `Worker_Binding.cryptoKey` config under the local runtime, so the dev
 * worker sees real non-extractable `CryptoKey`s in `env`. The fixture
 * carries the same HMAC material as a `raw` binding and a `jwk` binding
 * and cross-verifies a signature between them.
 */
test.provider(
  "secret_key bindings become native CryptoKeys under the local runtime",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const worker = yield* SecretKeyWorker;
          return { worker };
        }),
      );

      // The local provider serves from the dev proxy — proof no cloud call
      // ran.
      expect(deployed.worker.url).toMatch(/^http:\/\/localhost:\d+$/);

      const url = deployed.worker.url;
      const client = yield* HttpClient.HttpClient;

      const res = yield* Effect.gen(function* () {
        const res = yield* client.get(`${url}/`);
        if (res.status !== 200) {
          return yield* Effect.fail(new WorkerNotReady({ status: res.status }));
        }
        return res;
      }).pipe(
        Effect.retry({
          schedule: Schedule.exponential("500 millis"),
          times: 10,
        }),
      );

      const body = (yield* res.json) as {
        crossVerified: boolean;
        rawIsCryptoKey: boolean;
        jwkIsCryptoKey: boolean;
        algorithm: string;
        usages: string[];
        extractable: boolean;
      };
      // A signature from the raw-format key verifies with the jwk-format
      // key — both formats imported the same material correctly.
      expect(body.crossVerified).toBe(true);
      expect(body.rawIsCryptoKey).toBe(true);
      expect(body.jwkIsCryptoKey).toBe(true);
      expect(body.algorithm).toBe("HMAC");
      expect(body.usages).toEqual(["sign", "verify"]);
      // The Cloudflare API never marks bound keys extractable; the local
      // lowering matches.
      expect(body.extractable).toBe(false);
    }).pipe(
      Effect.onExit(() => stack.destroy()),
      logLevel,
    ),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"],
    timeout: 120_000,
  },
);

test.provider(
  "env SecretKeys keep resolved key material redacted across deployments",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const client = yield* HttpClient.HttpClient;
      const signatures: string[] = [];
      for (const source of ["direct", "output", "member", "member"] as const) {
        const program = Effect.map(secretKeyEnvWorker(source), (worker) => ({ url: worker.url }));
        const plan = yield* stack.plan(program);
        if (signatures.length === 3) {
          expect(plan.resources.EnvWorker.action).toBe("noop");
        }
        expect(formatPlanLines(plan, { detailed: true }).join("\n")).not.toContain("AQID");
        const { url } = yield* stack.deploy(program);
        expect(url).toMatch(/^http:\/\/localhost:\d+/);
        const response = yield* client.get(url!);
        const body = (yield* response.json) as {
          verified: boolean;
          extractable: boolean;
          signature: string;
        };
        expect(body.verified).toBe(true);
        expect(body.extractable).toBe(false);
        expect(body.signature).toHaveLength(44);
        signatures.push(body.signature);
        const row = yield* Effect.gen(function* () {
          const state = yield* yield* State.State;
          return yield* state.get({ stack: stack.name, stage: stack.stage, fqn: "EnvWorker" });
        }).pipe(Effect.provide(stack.state));
        expect(State.isResourceState(row)).toBe(true);
        const bindings = State.isResourceState(row)
          ? row.bindings.flatMap((b) => b.data.bindings ?? [])
          : [];
        expect(Redacted.isRedacted(bindings.find((b) => b.name === "SIGN")?.keyBase64)).toBe(true);
        const jwk = bindings.find((b) => b.name === "VERIFY")?.keyJwk;
        if (source === "member") {
          expect(Redacted.isRedacted(jwk?.kty)).toBe(true);
          expect(Redacted.isRedacted(jwk?.k)).toBe(true);
        } else {
          expect(Redacted.isRedacted(jwk)).toBe(true);
        }
      }
      expect(signatures[1]).not.toBe(signatures[0]);
      expect(signatures[2]).toBe(signatures[1]);
      expect(signatures[3]).toBe(signatures[2]);
    }).pipe(
      Effect.onExit(() => stack.destroy()),
      logLevel,
    ),
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"], timeout: 180_000 },
);
