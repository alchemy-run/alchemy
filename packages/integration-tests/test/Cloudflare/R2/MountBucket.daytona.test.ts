import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as r2 from "@distilled.cloud/cloudflare/r2";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import R2MountDaytonaSandbox, { MountDaytonaBucket } from "./fixtures/mount-daytona-sandbox.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Daytona.providers()),
});

const tags = ["provider:cloudflare", "provider:cloudflare:r2", "provider:daytona", "live"];
const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const getText = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((res) =>
      res.status === 200
        ? res.text
        : Effect.flatMap(res.text, (text) => Effect.fail(new Error(`${res.status}: ${text}`))),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
  );

const getJson = <T>(url: string) => getText(url).pipe(Effect.map((text) => JSON.parse(text) as T));

const buildSamplePdfPayload = (): Uint8Array => {
  const totalBytes = 6 * 1024 * 1024;
  const payload = new Uint8Array(totalBytes);
  const encoder = new TextEncoder();
  payload.set(encoder.encode("%PDF-1.7\n"), 0);
  payload.set(encoder.encode("MID-MARKER-3MB"), 3 * 1024 * 1024);
  const trailer = encoder.encode("\n%%EOF\n");
  payload.set(trailer, totalBytes - trailer.byteLength);
  return payload;
};

test.provider.skipIf(!!process.env.FAST)(
  "MountBucket mounts a prefix-scoped R2 bucket read-only inside a Daytona sandbox and serves multi-MB range reads",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* MountDaytonaBucket;
          const sandbox = yield* R2MountDaytonaSandbox;
          return { bucket, sandbox };
        }),
      );

      expect(deployed.sandbox.derivedImage).toBeTypeOf("string");
      expect(deployed.sandbox.derivedImage!.length).toBeGreaterThan(0);

      const { accountId } = yield* yield* CloudflareEnvironment;
      const sample = buildSamplePdfPayload();
      yield* r2.putObject({
        accountId,
        bucketName: deployed.bucket.bucketName,
        objectName: "project-a/sample.pdf",
        body: sample,
        contentType: "application/pdf",
      });
      yield* r2.putObject({
        accountId,
        bucketName: deployed.bucket.bucketName,
        objectName: "project-b/secret.txt",
        body: "sibling prefix secret",
      });

      const base = deployed.sandbox.url!;
      const rcloneVersion = yield* getText(`${base}/rclone-version`);
      expect(rcloneVersion).toMatch(/^rclone v/);

      interface RangeResponse {
        readonly dir: string;
        readonly entries: string[];
        readonly text: string;
        readonly writeRejected: boolean;
      }

      const head = yield* getJson<RangeResponse>(
        `${base}/range-read?file=sample.pdf&offset=0&size=8`,
      );
      expect(head.dir).toBe("/mnt/r2");
      expect(head.entries).toEqual(["sample.pdf"]);
      expect(head.text).toBe("%PDF-1.7");
      expect(head.writeRejected).toBe(true);

      const mid = yield* getJson<RangeResponse>(
        `${base}/range-read?file=sample.pdf&offset=${3 * 1024 * 1024}&size=14`,
      );
      expect(mid.text).toBe("MID-MARKER-3MB");

      const tail = yield* getJson<RangeResponse>(
        `${base}/range-read?file=sample.pdf&offset=${sample.byteLength - 6}&size=5`,
      );
      expect(tail.text).toBe("%%EOF");

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags, timeout: 600_000 },
);
