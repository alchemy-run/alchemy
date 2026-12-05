import { AccountApiToken } from "@alchemy.run/cloudflare/ApiToken";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import type * as Cloudflare from "@alchemy.run/cloudflare/Providers";
import * as R2 from "@alchemy.run/cloudflare/R2";
import * as Output from "alchemy/Output";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { ClusterBucket, type ClusterBucketShape } from "../Host.ts";

export interface R2BucketProps {
  /**
   * Where the bucket's data is kept. Changing it replaces the bucket.
   * @default "default"
   */
  jurisdiction?: R2.Bucket.Jurisdiction;
  /**
   * A hint for the region R2 puts the bucket in: the one nearest the pool.
   */
  locationHint?: R2.Bucket.Location;
  /**
   * Empty the bucket when it is destroyed. Without it, destroying a bucket
   * that holds a cluster's state fails, and the state is kept.
   * @default false
   */
  forceDestroy?: boolean;
}

/** Declare a cluster's R2 bucket, and the API token its nodes sign in with. */
export const declareR2Bucket = (id: string, props: R2BucketProps = {}) =>
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const bucket = yield* R2.Bucket(id, {
      ...(props.jurisdiction === undefined ? {} : { jurisdiction: props.jurisdiction }),
      ...(props.locationHint === undefined ? {} : { locationHint: props.locationHint }),
      forceDestroy: props.forceDestroy ?? false,
    });
    // R2's S3 API takes an API token as a key: its id, and the SHA-256 of
    // its value. The token reaches this one bucket's objects and nothing else.
    const token = yield* AccountApiToken(`${id}Token`);
    yield* token.bind`Workerd.ClusterBucket(${bucket.LogicalId})`({
      policies: [
        Output.all(bucket.bucketName, bucket.jurisdiction).pipe(
          Output.map(([bucketName, jurisdiction]) => ({
            effect: "allow" as const,
            permissionGroups: [
              "Workers R2 Storage Bucket Item Read" as const,
              "Workers R2 Storage Bucket Item Write" as const,
            ],
            resources: {
              [`com.cloudflare.edge.r2.bucket.${accountId}_${jurisdiction}_${bucketName}`]: "*",
            },
          })),
        ),
      ],
    });
    return {
      publishable: true,
      url: bucket.bucketName.pipe(Output.map((name) => `s3://${name}`)),
      environment: {
        AWS_ENDPOINT_URL: bucket.jurisdiction.pipe(
          Output.map((jurisdiction) =>
            jurisdiction === "default"
              ? `https://${accountId}.r2.cloudflarestorage.com`
              : `https://${accountId}.${jurisdiction}.r2.cloudflarestorage.com`,
          ),
        ),
        AWS_REGION: "auto",
        AWS_ACCESS_KEY_ID: token.tokenId,
        AWS_SECRET_ACCESS_KEY: token.value.pipe(
          Output.mapEffect((value) =>
            value.pipe(Redacted.value, sha256, Effect.map(Redacted.make)),
          ),
        ),
      },
    } satisfies ClusterBucketShape;
  });

/**
 * A cluster bucket on Cloudflare R2, for a pool on any platform. It
 * declares the bucket and an API token that reaches that bucket's objects
 * and nothing else, which the pool's nodes sign in with.
 *
 * R2 has no egress fee, so a pool outside Cloudflare pays nothing to read
 * its state back. Each pool keeps its cluster's keys under its own name, so
 * pools can share a bucket.
 *
 * ### Keeping a cluster's state in R2
 * **Example:** A pool on Fly, with its bucket on R2
 * ```typescript
 * export const Bucket = WorkerdCloudflare.R2Bucket("State");
 *
 * export const Default = WorkerdFly.MachinePool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** A bucket kept in the EU
 * ```typescript
 * export const Bucket = WorkerdCloudflare.R2Bucket("State", { jurisdiction: "eu" });
 * ```
 *
 * @layer
 * @provides Workerd.ClusterBucket
 * @product Cloudflare
 */
export const R2Bucket = (
  id: string,
  props: R2BucketProps = {},
): Layer.Layer<ClusterBucket, never, Cloudflare.Providers> =>
  Layer.effect(
    ClusterBucket,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        return { url: "", environment: {} } as ClusterBucketShape;
      }
      // The account is the one the Stack's Cloudflare providers deploy to.
      // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- CloudflareEnvironment is ambient wherever Cloudflare's providers are
      return yield* declareR2Bucket(id, props) as Effect.Effect<
        ClusterBucketShape,
        never,
        Cloudflare.Providers
      >;
    }),
  );
