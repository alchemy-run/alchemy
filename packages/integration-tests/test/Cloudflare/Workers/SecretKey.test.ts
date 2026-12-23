import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as State from "alchemy/State";
import { reveal, revealDeep } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { waitForWorkerToBeDeleted } from "../Utils/Worker.ts";
import { secretKeyEnvWorker } from "./fixtures/secret-key/stack.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

class KeyNotServed extends Data.TaggedError("KeyNotServed")<{
  status: number;
  previous?: string;
}> {}

/** Signs in the deployed Worker, once it serves a key other than the one behind `previous`. */
const signature = Effect.fn(function* (url: string, previous?: string) {
  const client = yield* HttpClient.HttpClient;
  return yield* Effect.gen(function* () {
    const response = yield* client.get(url);
    if (response.status !== 200) {
      return yield* new KeyNotServed({ status: response.status, previous });
    }
    const body = (yield* response.json) as {
      verified: boolean;
      extractable: boolean;
      signature: string;
    };
    // The raw key signs and the JWK verifies, so both carry the same material.
    expect(body.verified).toBe(true);
    expect(body.extractable).toBe(false);
    if (body.signature === previous) {
      return yield* new KeyNotServed({ status: response.status, previous });
    }
    return body.signature;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 15 }));
});

// #1606: `Output<Redacted<string>>` reached the upload still wrapped, and
// Cloudflare refused it: "cannot unmarshal object into Go struct field
// SecretKeyBinding.key_base64 of type string". #2748: `Output<string>` was
// uploaded, but its key material was stored in state unmarked.
test.provider(
  "SecretKeys derived from another resource upload, and stay redacted in state",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      yield* stack.destroy();

      const address = { stack: stack.name, stage: stack.stage, fqn: "EnvWorker" };
      const readRow = Effect.gen(function* () {
        const state = yield* yield* State.State;
        const row = yield* state.get(address);
        if (!State.isResourceState(row)) return expect.fail("EnvWorker has no state record");
        return row;
      }).pipe(Effect.provide(stack.state));
      const keysOf = (row: State.ResourceState) => {
        const bindings = row.bindings.flatMap((b) => b.data.bindings ?? []);
        return {
          raw: bindings.find((b) => b.name === "SIGN")?.keyBase64,
          jwk: bindings.find((b) => b.name === "VERIFY")?.keyJwk,
        };
      };
      const action = (program: ReturnType<typeof secretKeyEnvWorker>) =>
        Effect.map(stack.plan(program), (plan) => plan.resources.EnvWorker.action);

      // Each deploy uploads: a JWK built from a Random's member, then literal
      // keys, then whole keys from the same Random.
      const { url, workerName } = yield* stack.deploy(secretKeyEnvWorker("member"));
      const derived = yield* signature(url!);
      expect(Redacted.isRedacted(keysOf(yield* readRow).jwk.k)).toBe(true);

      yield* stack.deploy(secretKeyEnvWorker("direct"));
      yield* signature(url!, derived);

      yield* stack.deploy(secretKeyEnvWorker("output"));
      const whole = keysOf(yield* readRow);
      expect(Redacted.isRedacted(whole.raw)).toBe(true);
      expect(Redacted.isRedacted(whole.jwk)).toBe(true);
      expect(yield* action(secretKeyEnvWorker("output"))).toBe("noop");

      // A record written before key material was redacted holds it in plain
      // text. The next deploy plans an update and rewrites the record.
      const row = yield* readRow;
      yield* Effect.gen(function* () {
        const state = yield* yield* State.State;
        yield* state.set({
          ...address,
          value: {
            ...row,
            bindings: row.bindings.map((b) => ({
              ...b,
              data: {
                ...b.data,
                bindings: b.data.bindings?.map((item: Record<string, unknown>) =>
                  item.type === "secret_key"
                    ? {
                        ...item,
                        keyBase64: reveal(item.keyBase64),
                        keyJwk: revealDeep(item.keyJwk),
                      }
                    : item,
                ),
              },
            })),
          },
        });
      }).pipe(Effect.provide(stack.state));
      expect(Redacted.isRedacted(keysOf(yield* readRow).raw)).toBe(false);
      expect(yield* action(secretKeyEnvWorker("output"))).toBe("update");
      yield* stack.deploy(secretKeyEnvWorker("output"));
      const sealed = keysOf(yield* readRow);
      expect(Redacted.isRedacted(sealed.raw)).toBe(true);
      expect(Redacted.isRedacted(sealed.jwk)).toBe(true);
      expect(yield* action(secretKeyEnvWorker("output"))).toBe("noop");
      yield* signature(url!).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (served) => served === derived,
          times: 15,
        }),
        Effect.map((served) => expect(served).toBe(derived)),
      );

      yield* stack.destroy();
      yield* waitForWorkerToBeDeleted(workerName, accountId);
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"], timeout: 240_000 },
);
