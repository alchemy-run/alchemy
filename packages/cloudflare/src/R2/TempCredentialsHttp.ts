import * as Output from "alchemy/Output";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { requireLiveResource } from "../HttpBindingDev.ts";
import { authorizeWith } from "../HttpClientUtils.ts";
import type { Bucket } from "./Bucket.ts";
import { makeTempCredentialsClient } from "./internal/TempCredentials.ts";
import { s3CredentialsPolicy } from "./S3CredentialsBinding.ts";
import { TempCredentials, type TempCredentialsOptions } from "./TempCredentials.ts";

/**
 * HTTP-backed implementation of {@link TempCredentials} over Cloudflare's
 * `/accounts/{account_id}/r2/temp-access-credentials` API.
 *
 * Works on any host (Workers, Containers, Daytona sandboxes, Lambda, ECS tasks).
 * At deploy time it binds a bucket-scoped `AccountApiToken` (`Workers R2
 * Storage Bucket Item Read` and/or `Write` on that bucket only) onto the host;
 * at runtime it mints short-lived credentials derived from that parent token.
 *
 * @layer
 * @provides Cloudflare.R2.TempCredentials
 * @product R2
 * @category Storage & Databases
 */
export const TempCredentialsHttp = Layer.effect(
  TempCredentials,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const self = yield* Self;

    return Effect.fn("Cloudflare.R2.TempCredentials")(function* (
      bucket: Bucket,
      options?: TempCredentialsOptions,
    ) {
      const access = options?.access ?? "read";
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* requireLiveResource(bucket);
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // Share the binding id with `S3Credentials` / `*BucketHttp` so grants on
        // the same bucket and access level collapse into one token policy.
        yield* token.bind`Cloudflare.R2.S3Credentials(${bucket.LogicalId}, ${access})`({
          policies: [
            Output.all(bucket.bucketName, bucket.jurisdiction).pipe(
              Output.map(([bucketName, jurisdiction]) =>
                s3CredentialsPolicy(accountId, bucketName, jurisdiction, access),
              ),
            ),
          ],
        });
      }

      const tokenId = yield* token.tokenId;
      const tokenValue = yield* token.value;
      const accountId = yield* token.accountId;
      const bucketName = yield* bucket.bucketName;
      const jurisdiction = yield* bucket.jurisdiction;

      return makeTempCredentialsClient({
        authorize: authorizeWith({ value: tokenValue }),
        accountId,
        parentAccessKeyId: tokenId,
        bucketName,
        jurisdiction: Effect.map(jurisdiction, (j) => j as Bucket.Jurisdiction),
        defaultAccess: access,
      });
    });
  }),
);
