import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import StorageHost, {
  AdminBucket,
  ConfigurerBucket,
  ConfigViewerBucket,
  EditorBucket,
  UploaderBucket,
  ViewerBucket,
} from "./fixtures/storage-host.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: YandexCloud.providers(),
});

const tags = ["provider:yandex-cloud", "provider:yandex-cloud:storage", "live"];

const Stack = Alchemy.Stack(
  "YandexStorageBindings",
  { providers: YandexCloud.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* StorageHost;
    return {
      url: host.url,
      viewer: (yield* ViewerBucket).bucketName,
      uploader: (yield* UploaderBucket).bucketName,
      editor: (yield* EditorBucket).bucketName,
      configViewer: (yield* ConfigViewerBucket).bucketName,
      configurer: (yield* ConfigurerBucket).bucketName,
      admin: (yield* AdminBucket).bucketName,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 240_000 });

const s3 = Effect.provide(AwsCompatible.layerS3());

type Outcome = { ok?: true; error?: string };

/**
 * Call `?op=` until the outcome settles: a fresh role takes a moment to
 * propagate, so an allowed operation may be refused at first.
 */
const call = (op: string, until: (outcome: Outcome) => boolean) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(`${url}?op=${op}`).pipe(
      Effect.flatMap((response) =>
        response.status === 200
          ? (response.json as Effect.Effect<Outcome, unknown>)
          : Effect.fail(new Error(`HTTP ${response.status}`)),
      ),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
      Effect.repeat({ schedule: Schedule.spaced("3 seconds"), until, times: 10 }),
    );
  });

const allowed = (op: string) =>
  Effect.gen(function* () {
    expect(yield* call(op, (outcome) => outcome.ok === true)).toEqual({ ok: true });
  });

const refused = (op: string) =>
  Effect.gen(function* () {
    const outcome = yield* call(op, (o) => o.error !== undefined);
    expect(outcome.error).toContain("AccessDenied");
  });

describe("BucketViewer", { tags }, () => {
  test.provider(
    "reads and lists, but cannot write",
    () =>
      Effect.gen(function* () {
        const { viewer } = yield* stack;
        yield* S3.putObject({ Bucket: viewer, Key: "seed.txt", Body: "seed" }).pipe(s3);
        yield* allowed("viewer-get");
        yield* allowed("viewer-list");
        yield* refused("viewer-put");
      }),
    { timeout: 120_000 },
  );
});

describe("BucketUploader", { tags }, () => {
  test.provider(
    "uploads and reads back, but cannot delete",
    () =>
      Effect.gen(function* () {
        const { uploader } = yield* stack;
        yield* allowed("uploader-put");
        yield* allowed("uploader-get");
        const stored = yield* S3.headObject({ Bucket: uploader, Key: "up.txt" }).pipe(s3);
        expect(stored.ContentLength).toBe(2);
        yield* refused("uploader-delete");
      }),
    { timeout: 120_000 },
  );
});

describe("BucketEditor", { tags }, () => {
  test.provider(
    "uploads and deletes",
    () =>
      Effect.gen(function* () {
        const { editor } = yield* stack;
        yield* allowed("editor-put");
        yield* allowed("editor-delete");
        const gone = yield* S3.headObject({ Bucket: editor, Key: "ed.txt" }).pipe(
          s3,
          Effect.as(false),
          Effect.catchTag("NotFound", () => Effect.succeed(true)),
        );
        expect(gone).toBe(true);
      }),
    { timeout: 120_000 },
  );
});

describe("BucketConfigViewer", { tags }, () => {
  test.provider(
    "reads settings, but not objects",
    () =>
      Effect.gen(function* () {
        const { configViewer } = yield* stack;
        yield* S3.putObject({ Bucket: configViewer, Key: "seed.txt", Body: "seed" }).pipe(s3);
        // A bucket without CORS answers NoSuchCORSConfiguration: allowed to ask.
        const outcome = yield* call("configviewer-cors", (o) => !o.error?.includes("AccessDenied"));
        expect(outcome.error ?? "ok").not.toContain("AccessDenied");
        yield* refused("configviewer-get");
      }),
    { timeout: 120_000 },
  );
});

describe("BucketConfigurer", { tags }, () => {
  test.provider(
    "sets the bucket's CORS rules",
    () =>
      Effect.gen(function* () {
        const { configurer } = yield* stack;
        yield* allowed("configurer-cors");
        const cors = yield* S3.getBucketCors({ Bucket: configurer }).pipe(s3);
        expect(cors.CORSRules?.[0]?.AllowedMethods).toEqual(["GET"]);
      }),
    { timeout: 120_000 },
  );
});

describe("BucketAdmin", { tags }, () => {
  test.provider(
    "turns on versioning",
    () =>
      Effect.gen(function* () {
        const { admin } = yield* stack;
        yield* allowed("admin-versioning");
        const versioning = yield* S3.getBucketVersioning({ Bucket: admin }).pipe(s3);
        expect(versioning.Status).toBe("Enabled");
      }),
    { timeout: 120_000 },
  );
});
