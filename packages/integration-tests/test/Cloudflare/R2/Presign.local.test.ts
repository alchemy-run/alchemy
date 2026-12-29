import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Alchemy from "alchemy";
import { AwsClient } from "aws4fetch";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as pathe from "pathe";
import PresignLocalWorker, { PresignLocalBucket } from "./fixtures/presign/local-worker.ts";
import PresignRemoteWorker, { PresignRemoteBucket } from "./fixtures/presign/remote-worker.ts";
import { presignFields, presignRoundTrip } from "./fixtures/presign/roundtrip.ts";

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

/**
 * Under `alchemy dev` a locally-emulated bucket is served on the Worker's
 * local S3 endpoint with no extra configuration: the same
 * `PresignPutObject`/`PresignGetObject` code mints URLs that point at the dev
 * server, an unauthenticated client uploads through them, and the Worker's
 * native binding reads the object back from the same local simulator.
 */
test.provider(
  "presigned URLs round-trip against a locally-emulated bucket",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* PresignLocalBucket;
          const worker = yield* PresignLocalWorker;
          return { bucket, worker };
        }),
      );

      // `dev:` name + localhost URL — proof no cloud call ran
      expect(deployed.bucket.bucketName).toMatch(/^dev:/);
      expect(deployed.worker.url).toMatch(/^http:\/\/localhost:\d+$/);

      const { putUrl, getUrl } = yield* presignRoundTrip(
        deployed.worker.url!,
        "uploads/local file.txt",
      );
      const prefix = `${deployed.worker.url}/cdn-cgi/local/r2/s3/${encodeURIComponent(deployed.bucket.bucketName)}/`;
      expect(putUrl.startsWith(prefix)).toBe(true);
      expect(getUrl.startsWith(prefix)).toBe(true);
      yield* presignFields(deployed.worker.url!, "uploads/pinned.txt");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "provider:cloudflare:worker", "local"],
    timeout: 120_000,
  },
);

/**
 * Async (non-Effect) Workers get the same per-mode wiring through
 * `Cloudflare.R2.S3Credentials` on `env`: in dev it resolves to the Worker's
 * local S3 endpoint and local credentials, and `aws4fetch` presigns against
 * it.
 */
test.provider(
  "async Worker presigns with S3Credentials against a locally-emulated bucket",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          // The declaration form, as in async Worker modules
          const Bucket = Cloudflare.R2.Bucket("PresignAsyncBucket", {
            forceDestroy: true,
          });
          const worker = yield* Cloudflare.Worker("PresignAsyncWorker", {
            main: pathe.resolve(import.meta.dirname, "fixtures/presign/async-worker.ts"),
            env: {
              BUCKET: Bucket,
              BUCKET_S3: Cloudflare.R2.S3Credentials(Bucket, {
                access: "read-write",
              }),
            },
          });
          const bucket = yield* Bucket;
          return { bucket, worker };
        }),
      );

      expect(deployed.bucket.bucketName).toMatch(/^dev:/);
      expect(deployed.worker.url).toMatch(/^http:\/\/localhost:\d+$/);

      const { putUrl } = yield* presignRoundTrip(deployed.worker.url!, "uploads/async.txt");
      expect(putUrl.startsWith(`${deployed.worker.url}/cdn-cgi/local/r2/s3/`)).toBe(true);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "provider:cloudflare:worker", "local"],
    timeout: 120_000,
  },
);

/**
 * `Alchemy.remote()` keeps the bucket on real Cloudflare during dev: the
 * presign binding mints a scoped API token and signs URLs for R2's S3
 * endpoint, the upload lands in the real bucket (verified out-of-band), and
 * destroy removes it.
 */
test.provider(
  "Alchemy.remote() bucket presigns against real R2 in dev",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* PresignRemoteBucket;
          const worker = yield* PresignRemoteWorker;
          return { bucket, worker };
        }),
      );

      expect(deployed.bucket.bucketName).not.toMatch(/^dev:/);

      const { putUrl } = yield* presignRoundTrip(deployed.worker.url!, "uploads/remote.txt");
      expect(new URL(putUrl).hostname).toMatch(/\.r2\.cloudflarestorage\.com$/);
      yield* presignFields(deployed.worker.url!, "uploads/remote-pinned.txt");

      // Out-of-band: the upload is in the real bucket
      const { accountId } = yield* yield* CloudflareEnvironment;
      const object = yield* r2.getObject({
        accountId,
        bucketName: deployed.bucket.bucketName,
        objectName: "uploads/remote.txt",
      });
      const text = yield* object.body.pipe(Stream.decodeText, Stream.mkString);
      expect(text).toBe("uploaded via presigned url");

      yield* stack.destroy();

      const gone = yield* r2.getBucket({ accountId, bucketName: deployed.bucket.bucketName }).pipe(
        Effect.as(false),
        Effect.catchTag("NoSuchBucket", () => Effect.succeed(true)),
      );
      expect(gone).toBe(true);
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);

const sha256Base64 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => Buffer.from(digest).toString("base64")),
  );

/**
 * Drive the S3 endpoint the way an S3 SDK does: fetch the bucket's S3
 * credentials from the SPA Worker, then sign every request with SigV4.
 * PutObject verifies `x-amz-checksum-sha256` and keeps it, as R2 does.
 */
const s3ChecksumRoundTrip = (workerUrl: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const credentials = yield* client.get(`${workerUrl}/s3-credentials`).pipe(
      Effect.flatMap((res) => res.json),
      Effect.map((json) => json as unknown as Cloudflare.R2.S3CredentialsValue),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }),
    );
    const aws = new AwsClient({ ...credentials, service: "s3" });
    const objectUrl = (key: string) =>
      `${credentials.endpoint}/${encodeURIComponent(credentials.bucketName)}/${key}`;
    const send = (method: "GET" | "PUT", key: string, body?: string, sha256?: string) =>
      Effect.gen(function* () {
        const signed = yield* Effect.promise(() =>
          aws.sign(objectUrl(key), {
            method,
            body,
            headers: sha256 === undefined ? undefined : { "x-amz-checksum-sha256": sha256 },
          }),
        );
        let request = HttpClientRequest.make(method)(signed.url).pipe(
          HttpClientRequest.setHeaders(Object.fromEntries(signed.headers)),
        );
        if (body !== undefined) {
          request = request.pipe(HttpClientRequest.setBody(HttpBody.text(body)));
        }
        const res = yield* client.execute(request);
        return { status: res.status, body: yield* res.text };
      });

    const body = "checksummed upload";
    // Bounded: rides out (remote) API-token propagation
    const put = yield* send("PUT", "checksummed.txt", body, yield* sha256Base64(body)).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (res) => res.status !== 401 && res.status !== 403,
        times: 20,
      }),
    );
    expect(put).toEqual({ status: 200, body: "" });

    const get = yield* send("GET", "checksummed.txt");
    expect(get).toEqual({ status: 200, body });

    const { sha256 } = yield* client.get(`${workerUrl}/head?key=checksummed.txt`).pipe(
      Effect.flatMap((res) => res.json),
      Effect.map((json) => json as { sha256: string | null }),
    );
    expect(sha256).toBe(Buffer.from(yield* sha256Base64(body), "base64").toString("hex"));

    // R2's own messages, captured from a real bucket
    const hex = (base64: string) => Buffer.from(base64, "base64").toString("hex");
    const other = yield* sha256Base64("another body");
    const wrong = yield* send("PUT", "wrong.txt", body, other);
    expect(wrong.status).toBe(400);
    expect(wrong.body).toContain(
      `<Code>BadDigest</Code><Message>The SHA-256 checksum you specified did not match what we received.\nYou provided a SHA-256 checksum with value: ${hex(other)}\nActual SHA-256 was: ${hex(yield* sha256Base64(body))}</Message>`,
    );

    const invalid = yield* send("PUT", "invalid.txt", body, "not-a-digest");
    expect(invalid.status).toBe(400);
    expect(invalid.body).toContain(
      "<Code>InvalidDigest</Code><Message>The checksum or Content-MD5 you specified is not valid.</Message>",
    );
  });

const spaWorker = (bucket: ReturnType<typeof Cloudflare.R2.Bucket>) =>
  Cloudflare.Worker("PresignSpaWorker", {
    main: pathe.resolve(import.meta.dirname, "fixtures/presign/spa-worker.ts"),
    assets: {
      directory: pathe.resolve(import.meta.dirname, "fixtures/presign/spa"),
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/s3-credentials", "/head"],
    },
    env: {
      BUCKET: bucket,
      BUCKET_S3: Cloudflare.R2.S3Credentials(bucket, { access: "read-write" }),
    },
  });

/**
 * A Worker with SPA assets serves its assets ahead of the Worker, but the
 * local S3 endpoint is not an asset: a signed PutObject or GetObject to
 * `/cdn-cgi/local/r2/s3` reaches the bucket, not the SPA shell.
 */
test.provider(
  "S3 endpoint answers ahead of SPA assets and verifies x-amz-checksum-sha256",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const Bucket = Cloudflare.R2.Bucket("PresignSpaBucket", { forceDestroy: true });
          const worker = yield* spaWorker(Bucket);
          const bucket = yield* Bucket;
          return { bucket, worker };
        }),
      );
      expect(deployed.bucket.bucketName).toMatch(/^dev:/);

      // The assets do answer first: any other path is the SPA shell
      const client = yield* HttpClient.HttpClient;
      const shell = yield* client.get(`${deployed.worker.url}/some/route`, {
        headers: { "sec-fetch-mode": "navigate" },
      });
      expect(yield* shell.text).toContain("SPA shell");

      yield* s3ChecksumRoundTrip(deployed.worker.url!);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "provider:cloudflare:worker", "local"],
    timeout: 120_000,
  },
);

/**
 * The same checks against real R2 through `Alchemy.remote()`: the S3
 * credentials point at R2's own endpoint, which pins the local endpoint's
 * checksum behaviour to R2's.
 */
test.provider(
  "Alchemy.remote() bucket verifies x-amz-checksum-sha256 like the local endpoint",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const Bucket = Cloudflare.R2.Bucket("PresignSpaRemoteBucket", {
            forceDestroy: true,
          }).pipe(Alchemy.remote());
          const worker = yield* spaWorker(Bucket);
          const bucket = yield* Bucket;
          return { bucket, worker };
        }),
      );
      expect(deployed.bucket.bucketName).not.toMatch(/^dev:/);

      yield* s3ChecksumRoundTrip(deployed.worker.url!);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:r2", "provider:cloudflare:worker", "live"],
    timeout: 180_000,
  },
);
