/**
 * Railway CLI `up` equivalent: POST a gzipped Docker context to
 * backboard `/project/:id/environment/:id/up`. Railway builds the
 * generated Dockerfile; Alchemy never pushes an image.
 */
import { Credentials } from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

export class DeployUploadFailed extends Data.TaggedError("Railway.DeployUploadFailed")<{
  /** Unset when no response came back. */
  status?: number;
  message: string;
}> {}

export type UpResponse = {
  readonly deploymentId: string;
  readonly url: string;
  readonly logsUrl: string;
  readonly deploymentDomain: string;
};

const parseUpResponse = (value: unknown): UpResponse | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as Record<string, unknown>;
  if (typeof rec.deploymentId !== "string" || rec.deploymentId.length === 0) {
    return undefined;
  }
  return {
    deploymentId: rec.deploymentId,
    url: typeof rec.url === "string" ? rec.url : "",
    logsUrl: typeof rec.logsUrl === "string" ? rec.logsUrl : "",
    deploymentDomain: typeof rec.deploymentDomain === "string" ? rec.deploymentDomain : "",
  };
};

const uploadUrl = (input: {
  apiBaseUrl: string;
  projectId: string;
  environmentId: string;
  serviceId: string;
  message?: string;
}): string => {
  const base = input.apiBaseUrl.replace(/\/+$/, "");
  const url = new URL(`${base}/project/${input.projectId}/environment/${input.environmentId}/up`);
  url.searchParams.set("serviceId", input.serviceId);
  if (input.message !== undefined && input.message.length > 0) {
    url.searchParams.set("message", input.message);
  }
  return url.toString();
};

/**
 * The CLI's 90 s budget plus a second per 256 KiB. A half-open socket would
 * otherwise hang the deploy.
 */
const uploadTimeout = (bytes: number) => Duration.seconds(90 + Math.ceil(bytes / (256 * 1024)));

// An HTTP client error keeps its request, token header included, so only its
// text goes into the failure.
const scrubUploadError = (error: unknown, status?: number) =>
  new DeployUploadFailed({
    ...(status === undefined ? {} : { status }),
    message: `Railway /up request failed: ${String(error)}`,
  });

/**
 * Upload a gzipped tar of a generated Docker context. Railway builds
 * and deploys it. Same contract as `railway up`.
 */
export const uploadDeployTarball = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  tarball: Uint8Array;
  message?: string;
}) {
  const resolveCredentials = yield* Credentials;
  const env = yield* resolveCredentials;
  const http = yield* HttpClient.HttpClient;
  // Trimmed as the GraphQL transport trims it.
  const token = Redacted.value(env.token).trim();
  const url = uploadUrl({
    apiBaseUrl: env.apiBaseUrl,
    projectId: input.projectId,
    environmentId: input.environmentId,
    serviceId: input.serviceId,
    message: input.message,
  });
  // /up is a REST endpoint outside Railway's GraphQL schema, which distilled does
  // not generate, so its failures are one untyped DeployUploadFailed.
  let request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyUint8Array(input.tarball, "application/gzip"),
  );
  request =
    env.tokenKind === "project"
      ? request.pipe(HttpClientRequest.setHeader("Project-Access-Token", token))
      : request.pipe(HttpClientRequest.bearerToken(token));
  const timeout = uploadTimeout(input.tarball.byteLength);
  return yield* Effect.gen(function* () {
    const response = yield* http
      .execute(request)
      .pipe(Effect.mapError((error) => scrubUploadError(error)));
    if (response.status !== 200) {
      const body = yield* response.text.pipe(Effect.option, Effect.map(Option.getOrElse(() => "")));
      return yield* new DeployUploadFailed({
        status: response.status,
        message:
          body.length > 0 ? body : `Failed to upload code with status ${String(response.status)}`,
      });
    }
    const json = yield* response.json.pipe(
      Effect.mapError((error) => scrubUploadError(error, response.status)),
    );
    const parsed = parseUpResponse(json);
    if (parsed === undefined) {
      return yield* new DeployUploadFailed({
        status: response.status,
        message: "Railway /up did not return a deploymentId",
      });
    }
    return parsed;
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(
          new DeployUploadFailed({
            message: `Railway /up did not answer within ${Duration.format(timeout)}`,
          }),
        ),
    }),
  );
});

export const uploadMessage = (id: string, codeHash: string) => `alchemy ${id} ${codeHash}`;

const uploadBuildingOrBuilt = (status: string | null | undefined) =>
  status === "QUEUED" ||
  status === "WAITING" ||
  status === "NEEDS_APPROVAL" ||
  status === "INITIALIZING" ||
  status === "BUILDING" ||
  status === "DEPLOYING" ||
  status === "SUCCESS" ||
  status === "SLEEPING";

/**
 * The latest deployment, when it is an upload of `message` still building or
 * built, so a rerun waits for it instead of uploading again.
 */
export const queuedUploadOf = (
  latest: { id: string; status?: string | null; meta?: unknown } | null | undefined,
  message: string,
): string | undefined => {
  if (latest == null || !uploadBuildingOrBuilt(latest.status)) return undefined;
  const meta = latest.meta;
  const cliMessage =
    typeof meta === "object" && meta !== null && "cliMessage" in meta ? meta.cliMessage : undefined;
  return cliMessage === message ? latest.id : undefined;
};
