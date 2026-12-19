import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as kv from "@distilled.cloud/cloudflare/kv";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import BunnyHostScript, { Bucket, Namespace } from "./fixtures/bunny-edge-script.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "CloudflareBunnyHostStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const script = yield* BunnyHostScript;
    const bucket = yield* Bucket;
    const namespace = yield* Namespace;
    return {
      url: script.url.as<string>(),
      releaseId: script.releaseId,
      bucketName: bucket.bucketName,
      namespaceId: namespace.namespaceId,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; error?: string };

// A new `*.bunny.run` hostname and the created token take a while to start
// serving: retry until the route answers `ok`, then report the last answer so
// a real failure shows its Cloudflare error.
const call = (route: string, params: Record<string, string>) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("25 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.flatMap((body) => (body?.ok ? Effect.succeed(body) : Effect.fail(body))),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 15 }),
      Effect.catch((body) => Effect.succeed(body as Body)),
    );
  });

// Out-of-band: Cloudflare's API with the deployer's credentials.
const r2Object = (objectName: string) =>
  Effect.gen(function* () {
    const { bucketName } = yield* stack;
    const { accountId } = yield* yield* CloudflareEnvironment;
    const object = yield* r2.getObject({ accountId, bucketName, objectName });
    return yield* object.body.pipe(Stream.decodeText, Stream.mkString);
  });

const kvValue = (keyName: string) =>
  Effect.gen(function* () {
    const { namespaceId } = yield* stack;
    const { accountId } = yield* yield* CloudflareEnvironment;
    const found = yield* kv.getKey({ accountId, namespaceId, keyName });
    return yield* found.body.pipe(Stream.decodeText, Stream.mkString);
  });

describe(
  "Cloudflare *Http bindings on a bunny.net Edge Script",
  { tags: ["provider:bunny", "provider:cloudflare", "live"] },
  () => {
    // `test.provider` supplies the Cloudflare credentials for the out-of-band reads.
    test.provider(
      "R2 ReadWriteBucket",
      (_stack) =>
        Effect.gen(function* () {
          const body = yield* call("/r2", { key: "r2-roundtrip", value: "from-bunny" });
          expect(body).toEqual({ ok: true, result: "from-bunny" });
          expect(yield* r2Object("r2-roundtrip")).toBe("from-bunny");
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "KV ReadWriteNamespace",
      (_stack) =>
        Effect.gen(function* () {
          const body = yield* call("/kv", { key: "kv-roundtrip", value: "from-bunny" });
          expect(body).toEqual({ ok: true, result: "from-bunny" });
          expect(yield* kvValue("kv-roundtrip")).toBe("from-bunny");
        }),
      { timeout: 120_000 },
    );

    test(
      "Queues WriteQueue",
      Effect.gen(function* () {
        expect(yield* call("/queue", { key: "queue-send" })).toEqual({ ok: true, result: "sent" });
      }),
      { timeout: 120_000 },
    );

    // A plain `test`: a `deploy(Stack)` inside `test.provider` plans an
    // update of the script (observed 2026-12-19), so it can't show a no-op.
    test(
      "the created token survives an unchanged redeploy",
      Effect.gen(function* () {
        const { releaseId } = yield* stack;
        const again = yield* deploy(Stack);
        // Nothing changed, so no secret was rewritten and nothing released.
        expect(again.releaseId).toBe(releaseId);

        // Each route writes, then reads back, with the token bound at the first deploy.
        expect(yield* call("/r2", { key: "r2-redeploy", value: "after-redeploy" })).toEqual({
          ok: true,
          result: "after-redeploy",
        });
        expect(yield* call("/kv", { key: "kv-redeploy", value: "after-redeploy" })).toEqual({
          ok: true,
          result: "after-redeploy",
        });
        expect(yield* call("/queue", { key: "queue-redeploy" })).toEqual({
          ok: true,
          result: "sent",
        });
      }),
      { timeout: 300_000 },
    );
  },
);
