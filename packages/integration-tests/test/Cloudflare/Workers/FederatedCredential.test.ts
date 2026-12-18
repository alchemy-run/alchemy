import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as s3 from "@distilled.cloud/aws/s3";
import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack, { Program } from "./fixtures/federated-credential/stack.ts";

const providers = Layer.mergeAll(AWS.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

// A fresh workers.dev URL and the role's trust policy take a while to
// propagate: retry until S3 answers 2xx, then report the last answer so a
// real failure shows the binding's error code or S3's.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.timeout("20 seconds"),
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({ status: response.status, text })),
    ),
    Effect.flatMap((answer) =>
      answer.status >= 200 && answer.status < 300 ? Effect.succeed(answer) : Effect.fail(answer),
    ),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 30 }),
    Effect.catch((answer) => Effect.succeed(answer as { status: number; text: string })),
  );

describe(
  "Cloudflare.Workers.FederatedCredential",
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "provider:aws", "live"] },
  () => {
    test.provider(
      "the Worker is uploaded with a federated_credential binding",
      (_stack) =>
        Effect.gen(function* () {
          const { accountId, workerName } = yield* stack;
          const settings = yield* workers.getLegacyScriptAndVersionSettings({
            accountId,
            scriptName: workerName,
          });
          const binding = settings.bindings?.find((binding) => binding.name === "AWS");
          // The role is proven by the S3 round trip below. Cloudflare fills
          // in the default audience.
          expect(binding).toMatchObject({
            type: "federated_credential",
            provider: "aws",
            audience: "sts.amazonaws.com",
          });
        }),
      { timeout: 60_000 },
    );

    // The role reads the Worker through a ref and the Worker binds the role.
    // Neither may plan an update while nothing changed.
    test.provider(
      "a redeploy of the role and the Worker that names it plans no changes",
      (scratch) =>
        Effect.gen(function* () {
          yield* scratch.destroy();
          yield* scratch.deploy(Program);
          const plan = yield* scratch.plan(Program);
          expect(
            Object.fromEntries(
              Object.values(plan.resources).map((node) => [node.resource.LogicalId, node.action]),
            ),
          ).toEqual({
            CloudflareFederatedOidcProvider: "noop",
            FederatedCredentialBucket: "noop",
            FederatedCredentialRole: "noop",
            FederatedCredentialWorker: "noop",
          });
          yield* scratch.destroy();
        }),
      { timeout: 300_000 },
    );

    // `test.provider` supplies the AWS credentials for the out-of-band read.
    test.provider(
      "the Worker writes and reads S3 through the binding, holding no keys",
      (_stack) =>
        Effect.gen(function* () {
          const { url, bucketHost, bucketName } = yield* stack;
          const object = `${url}/${bucketHost}/federated.txt`;

          const put = yield* send(
            HttpClientRequest.put(object).pipe(HttpClientRequest.bodyText("from-worker")),
          );
          expect(put).toMatchObject({ status: 200 });

          const written = yield* s3.getObject({ Bucket: bucketName, Key: "federated.txt" });
          expect(written.ContentLength).toBe("from-worker".length);

          const get = yield* send(HttpClientRequest.get(object));
          expect(get).toEqual({ status: 200, text: "from-worker" });
        }),
      { timeout: 180_000 },
    );
  },
);
