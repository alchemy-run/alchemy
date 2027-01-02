import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import TempCredentialsWorker, { TempCredsBucket } from "./fixtures/temp-credentials-worker.ts";

const { test } = Test.make({
  providers: Cloudflare.providers(),
});

const tags = [
  "provider:cloudflare",
  "provider:cloudflare:r2",
  "provider:cloudflare:worker",
  "live",
];
const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

class WorkerNotReady extends Data.TaggedError("WorkerNotReady")<{
  status: number;
  body: string;
}> {}

const ready = Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(20)]);

const untilOk = <E, R>(eff: Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>) =>
  eff.pipe(
    Effect.flatMap((res) =>
      res.status === 200
        ? Effect.succeed(res)
        : res.text.pipe(
            Effect.flatMap((body) => Effect.fail(new WorkerNotReady({ status: res.status, body }))),
          ),
    ),
    Effect.retry({
      while: (e): e is WorkerNotReady => e instanceof WorkerNotReady,
      schedule: ready,
    }),
  );

interface MintedCredentials {
  readonly endpoint: string;
  readonly bucketName: string;
  readonly jurisdiction: string;
  readonly region: "auto";
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
  readonly expiresAt: string;
}

const signedS3Request = Effect.fn(function* (options: {
  readonly creds: MintedCredentials;
  readonly method: "GET" | "PUT";
  readonly url: string;
  readonly body?: string;
}) {
  const signed = yield* SigV4.sign({
    method: options.method,
    url: options.url,
    body: options.body,
    accessKeyId: options.creds.accessKeyId,
    secretAccessKey: Redacted.make(options.creds.secretAccessKey),
    sessionToken: Redacted.make(options.creds.sessionToken),
    service: "s3",
    region: options.creds.region,
  });
  const base =
    options.method === "PUT"
      ? HttpClientRequest.put(signed.url).pipe(
          HttpClientRequest.setBody(HttpBody.text(options.body ?? "")),
        )
      : HttpClientRequest.get(signed.url);
  return yield* HttpClient.execute(base.pipe(HttpClientRequest.setHeaders(signed.headers)));
});

test.provider(
  "TempCredentials mints prefix-scoped credentials that read allowed prefixes and deny siblings",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* TempCredsBucket;
          const worker = yield* TempCredentialsWorker;
          return { bucket, worker };
        }),
      );

      const base = deployed.worker.url!;
      yield* untilOk(
        HttpClient.execute(
          HttpClientRequest.put(
            `${base}/seed?key=${encodeURIComponent("project-a/hello.txt")}`,
          ).pipe(HttpClientRequest.setBody(HttpBody.text("hello from project-a"))),
        ),
      );
      yield* untilOk(
        HttpClient.execute(
          HttpClientRequest.put(
            `${base}/seed?key=${encodeURIComponent("project-b/secret.txt")}`,
          ).pipe(HttpClientRequest.setBody(HttpBody.text("top secret project-b"))),
        ),
      );

      const mintedRes = yield* untilOk(
        HttpClient.execute(
          HttpClientRequest.post(
            `${base}/mint?mode=read&prefix=${encodeURIComponent("project-a/")}&ttlSeconds=600`,
          ),
        ),
      );
      const minted = (yield* mintedRes.json) as unknown as MintedCredentials;

      expect(minted.bucketName).toBe(deployed.bucket.bucketName);
      expect(minted.region).toBe("auto");
      expect(minted.sessionToken.length).toBeGreaterThan(0);

      const objectBase = `${minted.endpoint}/${encodeURIComponent(minted.bucketName)}`;
      const allowedRes = yield* signedS3Request({
        creds: minted,
        method: "GET",
        url: `${objectBase}/project-a/hello.txt`,
      });
      expect(allowedRes.status).toBe(200);
      expect(yield* allowedRes.text).toBe("hello from project-a");

      const deniedRes = yield* signedS3Request({
        creds: minted,
        method: "GET",
        url: `${objectBase}/project-b/secret.txt`,
      });
      expect(deniedRes.status).toBe(403);
      expect(yield* deniedRes.text).not.toContain("top secret project-b");

      const writeDeniedRes = yield* signedS3Request({
        creds: minted,
        method: "PUT",
        url: `${objectBase}/project-a/write.txt`,
        body: "should fail",
      });
      expect(writeDeniedRes.status).toBe(403);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 180_000 },
);
