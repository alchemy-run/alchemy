/**
 * Shared presign coverage for the S3-compatible bucket bindings (Fly
 * Tigris, DigitalOcean Spaces, Railway). A fixture serves
 * {@link presignRoutes} next to its other routes; its suite calls
 * {@link expectPresignedRoundTrip} on the deployed URL.
 */
import { expect } from "@alchemy.run/test";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schedule from "effect/Schedule";

/** Object the test uploads through the presigned PUT and reads back. */
export const PRESIGNED_KEY = "presigned/upload.txt";
export const PRESIGNED_BODY = "hello through a presigned PUT";
export const PRESIGNED_DISPOSITION = 'attachment; filename="upload.txt"';

interface PresignedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
}

/**
 * `GET /presign-put` and `GET /presign-get` for a fixture's `fetch`:
 * `undefined` for any other path. The PUT pins the type and size and
 * refuses an overwrite; the GET overrides the response disposition.
 */
export const presignRoutes = <R1, R2>(
  path: string,
  presignPut: (request: {
    Key: string;
    ContentType?: string;
    ContentLength?: number;
    IfNoneMatch?: string;
    Metadata?: Record<string, string>;
    expiresIn?: number;
  }) => Effect.Effect<PresignedRequest, unknown, R1>,
  presignGet: (request: {
    Key: string;
    ResponseContentDisposition?: string;
    expiresIn?: number;
  }) => Effect.Effect<PresignedRequest, unknown, R2>,
) => {
  if (path === "/presign-put") {
    return presignPut({
      Key: PRESIGNED_KEY,
      ContentType: "text/plain",
      ContentLength: PRESIGNED_BODY.length,
      IfNoneMatch: "*",
      Metadata: { source: "presigned" },
      expiresIn: 300,
    }).pipe(Effect.orDie, Effect.flatMap(HttpServerResponse.json));
  }
  if (path === "/presign-get") {
    return presignGet({
      Key: PRESIGNED_KEY,
      ResponseContentDisposition: PRESIGNED_DISPOSITION,
      expiresIn: 300,
    }).pipe(Effect.orDie, Effect.flatMap(HttpServerResponse.json));
  }
  return undefined;
};

class NotReady extends Data.TaggedError("NotReady")<{ status: number }> {}

const presigned = (url: string) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.get(url);
    if (response.status !== 200) return yield* new NotReady({ status: response.status });
    return (yield* response.json) as unknown as PresignedRequest;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }));

const put = (upload: PresignedRequest, body: string, headers: Record<string, string>) =>
  HttpClient.execute(
    HttpClientRequest.put(upload.url).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.bodyText(body, "text/plain"),
    ),
  );

/**
 * Mint a PUT and a GET through the deployed fixture at `baseUrl`, then
 * use them with no credentials: the signed size and overwrite policy are
 * enforced, the upload lands, and the download carries the signed
 * disposition.
 */
export const expectPresignedRoundTrip = Effect.fn(function* (baseUrl: string) {
  const upload = yield* presigned(`${baseUrl}/presign-put`);
  expect(upload.method).toBe("PUT");
  expect(new URL(upload.url).searchParams.get("x-amz-meta-source")).toBe("presigned");
  expect(upload.headers).toEqual({
    "content-length": String(PRESIGNED_BODY.length),
    "content-type": "text/plain",
    "if-none-match": "*",
  });

  // A body of another size does not match the signed Content-Length.
  const oversized = yield* put(upload, `${PRESIGNED_BODY}, and more`, {
    ...upload.headers,
    "content-length": String(PRESIGNED_BODY.length + 10),
  });
  expect(oversized.status).toBe(403);

  const uploaded = yield* put(upload, PRESIGNED_BODY, upload.headers);
  expect(uploaded.status).toBe(200);
  // IfNoneMatch "*": the same URL cannot overwrite the object it created.
  const overwrite = yield* put(upload, PRESIGNED_BODY, upload.headers);
  expect(overwrite.status).toBe(412);

  const download = yield* presigned(`${baseUrl}/presign-get`);
  expect(download.method).toBe("GET");
  const response = yield* HttpClient.get(download.url);
  expect(response.status).toBe(200);
  expect(response.headers["content-disposition"]).toBe(PRESIGNED_DISPOSITION);
  expect(yield* response.text).toBe(PRESIGNED_BODY);
});
