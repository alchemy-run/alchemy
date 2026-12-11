import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

export const TempCredsBucket = Cloudflare.R2.Bucket("TempCredsBucket", {
  forceDestroy: true,
});

/**
 * Worker exercising {@link Cloudflare.R2.TempCredentials} and
 * {@link Cloudflare.R2.TempCredentialsHttp}: seeds objects via the native
 * binding and mints prefix-scoped temporary S3 credentials on demand.
 */
export default class TempCredentialsWorker extends Cloudflare.Worker<TempCredentialsWorker>()(
  "TempCredentialsWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const bucket = yield* TempCredsBucket;
    const r2 = yield* Cloudflare.R2.ReadWriteBucket(bucket);
    const tempRead = yield* Cloudflare.R2.TempCredentials(bucket);
    const tempReadWrite = yield* Cloudflare.R2.TempCredentials(bucket, {
      access: "read-write",
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");

        if (url.pathname === "/seed" && request.method === "PUT") {
          const key = url.searchParams.get("key") ?? "";
          const body = yield* request.text.pipe(Effect.orDie);
          yield* r2.put(key, body).pipe(Effect.orDie);
          return HttpServerResponse.text("ok");
        }

        if (url.pathname === "/mint") {
          const mode = url.searchParams.get("mode") ?? "read";
          const prefix = url.searchParams.get("prefix");
          const ttlParam = url.searchParams.get("ttlSeconds");
          const ttlSeconds = ttlParam ? Number(ttlParam) : undefined;
          const client = mode === "read-write" ? tempReadWrite : tempRead;
          const creds = yield* client
            .create({
              prefixes: prefix ? [prefix] : undefined,
              ttlSeconds,
            })
            .pipe(Effect.orDie);

          return yield* HttpServerResponse.json({
            endpoint: creds.endpoint,
            bucketName: creds.bucketName,
            jurisdiction: creds.jurisdiction,
            region: creds.region,
            accessKeyId: creds.accessKeyId,
            secretAccessKey: Redacted.value(creds.secretAccessKey),
            sessionToken: Redacted.value(creds.sessionToken),
            expiresAt: creds.expiresAt,
          });
        }

        return HttpServerResponse.text("Not Found", { status: 404 });
      }),
    };
  }).pipe(
    Effect.provide(Cloudflare.R2.ReadWriteBucketBinding),
    Effect.provide(Cloudflare.R2.TempCredentialsHttp),
  ),
) {}
