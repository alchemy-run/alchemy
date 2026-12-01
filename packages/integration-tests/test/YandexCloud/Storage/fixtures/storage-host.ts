import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

// One bucket per role, so a role's limits are not hidden by another's grant.
export const ViewerBucket = YandexCloud.Storage.Bucket("ViewerBucket", { forceDestroy: true });
export const UploaderBucket = YandexCloud.Storage.Bucket("UploaderBucket", { forceDestroy: true });
export const EditorBucket = YandexCloud.Storage.Bucket("EditorBucket", { forceDestroy: true });
export const ConfigViewerBucket = YandexCloud.Storage.Bucket("ConfigViewerBucket", {
  forceDestroy: true,
});
export const ConfigurerBucket = YandexCloud.Storage.Bucket("ConfigurerBucket", {
  forceDestroy: true,
});
export const AdminBucket = YandexCloud.Storage.Bucket("AdminBucket", { forceDestroy: true });

type Outcome = { readonly ok?: true; readonly error?: string };

const CORS = {
  CORSConfiguration: { CORSRules: [{ AllowedMethods: ["GET"], AllowedOrigins: ["*"] }] },
};

/**
 * Runs one storage operation per `?op=`, through the capability it names,
 * and answers `{ ok: true }` or `{ error: <tag or S3 code> }`.
 */
export default class StorageHost extends YandexCloud.Functions.Function<StorageHost>()(
  "StorageHost",
  { main: import.meta.url, public: true, secretEnv: "env" },
  Effect.gen(function* () {
    const viewerBucket = yield* ViewerBucket;
    const uploaderBucket = yield* UploaderBucket;
    const configViewerBucket = yield* ConfigViewerBucket;
    const viewer = yield* YandexCloud.Storage.BucketViewer(viewerBucket);
    const uploader = yield* YandexCloud.Storage.BucketUploader(uploaderBucket);
    const editor = yield* YandexCloud.Storage.BucketEditor(yield* EditorBucket);
    const configViewer = yield* YandexCloud.Storage.BucketConfigViewer(configViewerBucket);
    // Bucket names, for the calls made around the capabilities below.
    const viewerName = yield* viewerBucket.bucketName;
    const uploaderName = yield* uploaderBucket.bucketName;
    const configViewerName = yield* configViewerBucket.bucketName;
    const configurer = yield* YandexCloud.Storage.BucketConfigurer(yield* ConfigurerBucket);
    const admin = yield* YandexCloud.Storage.BucketAdmin(yield* AdminBucket);

    // Each operation's outcome: `{ ok: true }`, or the tag of its typed error.
    const outcome = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.as<Outcome>({ ok: true }),
        Effect.catch((error) => Effect.succeed<Outcome>({ error: error._tag })),
      );

    const ops = {
      "viewer-get": outcome(viewer.getObject({ Key: "seed.txt" })),
      "viewer-list": outcome(viewer.listObjectsV2({})),
      "uploader-put": outcome(uploader.putObject({ Key: "up.txt", Body: "up" })),
      "uploader-get": outcome(uploader.getObject({ Key: "up.txt" })),
      "editor-put": outcome(editor.putObject({ Key: "ed.txt", Body: "ed" })),
      "editor-delete": outcome(editor.deleteObject({ Key: "ed.txt" })),
      "configviewer-cors": outcome(configViewer.getBucketCors({})),
      "configurer-cors": outcome(configurer.putBucketCors(CORS)),
      "admin-versioning": outcome(
        admin.putBucketVersioning({ VersioningConfiguration: { Status: "Enabled" } }),
      ),
    };
    // Operations a role does not allow, called straight through S3 with the
    // function's own IAM token: the cloud, not the client, must refuse them.
    const direct =
      <A, E, R>(call: (bucket: string) => Effect.Effect<A, E, R>) =>
      (name: Effect.Effect<string>) =>
        Effect.flatMap(name, (bucket) =>
          call(bucket).pipe(Effect.provide(AwsCompatible.layerS3())),
        );
    const denied = {
      "viewer-put": outcome(
        direct((Bucket) => S3.putObject({ Bucket, Key: "x.txt", Body: "x" }))(viewerName),
      ),
      "uploader-delete": outcome(
        direct((Bucket) => S3.deleteObject({ Bucket, Key: "up.txt" }))(uploaderName),
      ),
      "configviewer-get": outcome(
        direct((Bucket) => S3.getObject({ Bucket, Key: "seed.txt" }))(configViewerName),
      ),
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const op = new URL(request.url, "http://x").searchParams.get("op") ?? "";
        const all = { ...ops, ...denied };
        if (!(op in all)) return HttpServerResponse.text(`unknown op ${op}`, { status: 400 });
        const result = yield* all[op as keyof typeof all];
        return yield* HttpServerResponse.json(result);
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        YandexCloud.Storage.BucketViewerHttp,
        YandexCloud.Storage.BucketUploaderHttp,
        YandexCloud.Storage.BucketEditorHttp,
        YandexCloud.Storage.BucketConfigViewerHttp,
        YandexCloud.Storage.BucketConfigurerHttp,
        YandexCloud.Storage.BucketAdminHttp,
      ),
    ),
  ),
) {}
