# @alchemy.run/yandex-cloud

Yandex Cloud for [Alchemy](https://alchemy.run). Declare Cloud Functions, Object Storage buckets, YDB databases and service accounts in the same TypeScript program as the code that uses them. Capabilities are named after Yandex Cloud IAM roles and grant that one role on that one resource to the function's service account.

```sh
npm install alchemy @alchemy.run/yandex-cloud effect
```

A Cloud Function binds two Object Storage roles on a bucket:

```typescript
// src/api.ts
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

export default class Api extends YandexCloud.Functions.Function<Api>()(
  "Api",
  {
    main: import.meta.url,
    public: true,
    // `Redacted` env values go into the function's own environment
    // (free tier) instead of a Lockbox secret, the default.
    secretEnv: "env",
  },
  Effect.gen(function* () {
    const bucket = yield* YandexCloud.Storage.Bucket("Uploads");
    // Each capability is one Object Storage role, assigned on this bucket
    // only, to the function's service account.
    const uploader = yield* YandexCloud.Storage.BucketUploader(bucket); // storage.uploader
    const viewer = yield* YandexCloud.Storage.BucketViewer(bucket); // storage.viewer

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const key = request.url.split("/").pop()!;
        if (request.method === "PUT") {
          yield* uploader.putObject({ Key: key, Body: yield* request.text });
          return HttpServerResponse.empty({ status: 201 });
        }
        const object = yield* viewer.getObject({ Key: key }).pipe(
          Effect.catchTag("NoSuchKey", () => Effect.succeed(undefined)),
        );
        if (!object?.Body) {
          return HttpServerResponse.text("Not found", { status: 404 });
        }
        return HttpServerResponse.stream(object.Body);
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(YandexCloud.Storage.BucketUploaderHttp, YandexCloud.Storage.BucketViewerHttp),
    ),
  ),
) {}
```

The Stack deploys it, and keeps its state in Object Storage:

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as Effect from "effect/Effect";
import Api from "./src/api.ts";

export default Alchemy.Stack(
  "MyApp",
  {
    providers: YandexCloud.providers(),
    state: YandexCloud.state(),
  },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);
```

`alchemy deploy` creates the bucket, the function, its service account, and two access bindings on that bucket only: `storage.uploader` and `storage.viewer`. State goes to a private, versioned bucket `alchemy-state-<folderId>` in your folder, created on first use.

## Credentials

Every call authenticates with an IAM token. Alchemy exchanges one of these for it and refreshes it:

| Secret | Profile field | CI variable |
| --- | --- | --- |
| Service account authorized key (`yc iam key create --output key.json`) | `serviceAccountKey` | `YC_SERVICE_ACCOUNT_KEY` |
| Yandex account OAuth token | `oauthToken` | `YC_OAUTH_TOKEN` |
| IAM token (`yc iam create-token`, expires within 12 hours) | `iamToken` | `YC_IAM_TOKEN` |

Each profile also names the folder to deploy into (`folderId` / `YC_FOLDER_ID`), and optionally its cloud and default zone (`YC_CLOUD_ID`, `YC_ZONE`, default `ru-central1-a`):

```sh
alchemy profile edit --add YandexCloud
```

## How Yandex Cloud maps onto Alchemy

| Concept | AWS | Yandex Cloud |
| --- | --- | --- |
| Where resources live | account + region | cloud → folder, zones `ru-central1-a/b/d` |
| Runtime identity | Lambda execution role | function's service account |
| Least privilege | IAM policy statements on the role | one IAM role assigned on one resource (bucket, function, database) |
| Capabilities | one per API operation (`S3.PutObject`) | one per IAM role (`Storage.BucketUploader`) |
| Secret environment | SSM SecureString parameter | Lockbox secret (`secretEnv: "lockbox"`, the default) or the function's own environment (`"env"`) |
| State store | S3 bucket | Object Storage bucket, S3 API with an IAM token |
| Ownership markers | tags | labels `alchemy_stack`, `alchemy_stage`, `alchemy_id` |

## Learn more

- [Yandex Cloud on alchemy.run](https://alchemy.run/yandex-cloud)
- [API reference](https://alchemy.run/providers)
- [Yandex Cloud documentation](https://yandex.cloud/docs)
