import * as AI from "@alchemy.run/ai";
import * as AIModal from "@alchemy.run/ai/Modal";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { s3CredentialsPolicy } from "@alchemy.run/cloudflare/R2/S3CredentialsBinding";
import * as Modal from "@alchemy.run/modal";
import * as Output from "alchemy/Output";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { api, desk } from "../sandboxes/desk.ts";

const Base = Effect.gen(function* () {
  const app = yield* Modal.App("ModalBucketApp", {});
  return yield* Modal.Image("ModalBucketBase", {
    app,
    image: "debian:bookworm-slim",
    // Modal gives identical builds one image id, and destroying a stack
    // deletes it: an image of its own keeps this suite apart from the others.
    commands: ["RUN echo bucket > /fixture.txt"],
  });
});

/** A Cloudflare R2 bucket, which Modal mounts through its S3 API. */
const Files = Cloudflare.R2.Bucket("ModalBucketFiles", { forceDestroy: true });

/** An account token scoped to the bucket: R2 derives its S3 keys from it. */
const FilesToken = Cloudflare.ApiToken.AccountApiToken(
  "ModalBucketFilesToken",
  Effect.gen(function* () {
    const bucket = yield* Files;
    return {
      policies: [
        Output.all(bucket.accountId, bucket.bucketName, bucket.jurisdiction).pipe(
          Output.map(([accountId, bucketName, jurisdiction]) =>
            s3CredentialsPolicy(accountId, bucketName, jurisdiction, "read-write"),
          ),
        ),
      ],
    };
  }),
);

/** The bucket's S3 keys, as Modal's cloud bucket mounts read them. */
const FilesKeys = Modal.Secret(
  "ModalBucketFilesKeys",
  Effect.gen(function* () {
    const token = yield* FilesToken;
    return {
      env: {
        AWS_ACCESS_KEY_ID: token.tokenId,
        // R2's secret access key is the SHA-256 of the token value.
        AWS_SECRET_ACCESS_KEY: token.value.pipe(
          Output.mapEffect((value) => sha256(Redacted.value(value))),
        ),
      },
    };
  }),
);

const Workspaces = AIModal.BucketWorkspaces(Files, { secret: FilesKeys });

/** Sandboxes that keep their files in a bucket, mounted as each one is created. */
const SandboxLive = AIModal.Sandboxes(Base).pipe(Layer.provide(Workspaces));

export class ModalBucketDesk extends Cloudflare.DurableObject<ModalBucketDesk>()(
  "ModalBucketDesk",
  desk(SandboxLive),
) {}

export default class ModalBucketApi extends Cloudflare.Worker<ModalBucketApi>()(
  "ModalBucketApi",
  { main: import.meta.url },
  api(ModalBucketDesk),
) {}

/**
 * A pairing Modal cannot serve: it mounts a bucket as it creates a sandbox,
 * and these sandboxes are the machine the program runs on.
 */
export class ModalBucketRefused extends Cloudflare.Worker<ModalBucketRefused>()(
  "ModalBucketRefused",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AI.Sandboxes;
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(AI.LocalSandboxes().pipe(Layer.provide(Workspaces)))),
) {}
