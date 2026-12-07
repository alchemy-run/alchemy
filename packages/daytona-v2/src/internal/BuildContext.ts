import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import * as DockerfileParser from "@alchemy.run/docker/DockerfileParser";
import * as images from "@distilled.cloud/daytona/v2/images";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import { tar } from "./Tar.ts";

/** Uploading a build context part to Daytona's presigned URL failed. */
export class BuildContextUploadFailed extends Data.TaggedError(
  "DaytonaV2.BuildContextUploadFailed",
)<{
  readonly uploadId: string;
  readonly partNumber: number;
  readonly status?: number;
  readonly message: string;
}> {}

const unredact = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

/**
 * Upload a build plan's Dockerfile and context files to Daytona v2 via
 * `POST /build-contexts`, multipart presigned `PUT`s, and
 * `POST /build-contexts/{id}/complete`. Returns `{ uploadId, regionId }`.
 */
export const uploadBuildContext = Effect.fn(function* (
  plan: BuildPlan.BuildPlan,
  regionId?: string,
) {
  const dockerfile = DockerfileParser.render(plan.dockerfile);
  const dockerfileBytes = yield* Effect.sync(() => new TextEncoder().encode(dockerfile));
  const contextEntries = yield* Effect.forEach(plan.files, (file) =>
    Effect.map(BuildPlan.readContextFile(file), (bytes) => ({
      path: file.path,
      mode: file.mode,
      bytes,
    })),
  );
  // Always place the rendered Dockerfile (with baked ARG defaults) at Dockerfile.
  const entries = [
    { path: "Dockerfile", mode: 0o644, bytes: dockerfileBytes },
    ...contextEntries.filter((entry) => entry.path !== "Dockerfile"),
  ];
  const archive = yield* Effect.sync(() => tar(entries));
  const archiveSha256 = yield* sha256(archive);

  const upload = yield* images.createBuildContextUpload({
    bytes: archive.byteLength,
    dockerfile: "Dockerfile",
    region_id: regionId,
    sha256: archiveSha256,
  });

  if (upload.state === "ready") {
    return { uploadId: upload.id, regionId: upload.region_id };
  }

  const client = yield* HttpClient.HttpClient;
  const partSize = upload.part_size ?? archive.byteLength;
  const parts = [...upload.parts].sort((a, b) => a.part_number - b.part_number);
  for (const part of parts) {
    const start = (part.part_number - 1) * partSize;
    const slice = archive.subarray(start, start + part.bytes);
    // Presigned upload URL returned by `images.createBuildContextUpload` to use as-is.
    const request = HttpClientRequest.put(unredact(part.url)).pipe(
      HttpClientRequest.setBody(HttpBody.uint8Array(slice, "application/octet-stream")),
    );
    yield* client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.mapError(
        (cause) =>
          new BuildContextUploadFailed({
            uploadId: upload.id,
            partNumber: part.part_number,
            status: cause.response?.status,
            message: `Failed to upload build context part ${part.part_number}: ${cause.message}`,
          }),
      ),
    );
  }

  const completed = yield* images.uploadCompleteBuildContext({
    id: upload.id,
    region_id: upload.region_id,
  });
  return { uploadId: completed.id, regionId: completed.region_id };
});
