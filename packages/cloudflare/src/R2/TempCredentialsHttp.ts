import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import type { Policy } from "../ApiToken/Common.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { requireLiveResource } from "../HttpBindingDev.ts";
import { authorizeWith } from "../HttpClientUtils.ts";
import type { Bucket } from "./Bucket.ts";
import { makeTempCredentialsClient } from "./internal/TempCredentials.ts";
import { TempCredentials, type TempCredentialsOptions } from "./TempCredentials.ts";

/**
 * The account-level R2 policy bound for `TempCredentialsHttp`.
 *
 * Cloudflare's `POST /accounts/{account_id}/r2/temp-access-credentials`
 * rejects bucket-item-only tokens (`Workers R2 Storage Bucket Item Read`/`Write`
 * on `com.cloudflare.edge.r2.bucket.*`) with `401 Unauthorized` and requires an
 * account-level R2 grant (`Workers R2 Storage Write` on
 * `com.cloudflare.api.account.<accountId>`). Runtime requests then narrow
 * derived S3 session credentials to one bucket and optional `prefixes` /
 * `objects` / read-only `permission`.
 */
export const tempCredentialsPolicy = (accountId: string): Policy => ({
  effect: "allow",
  permissionGroups: ["Workers R2 Storage Write"],
  resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
});

/**
 * HTTP-backed implementation of {@link TempCredentials} over Cloudflare's
 * `/accounts/{account_id}/r2/temp-access-credentials` API.
 *
 * Works on any host (Workers, Containers, Daytona sandboxes, Lambda, ECS tasks).
 * At deploy time it binds an account-level `Workers R2 Storage Write`
 * {@link AccountApiToken} onto the host; at runtime it mints short-lived
 * single-bucket, prefix-/object-scoped credentials derived from that parent
 * token. For untrusted sandboxes, run this layer inside a `SandboxGateway` and
 * forward only the minted temporary credentials.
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
        // Share the binding id with `R2.WriteStorage` (`R2(Workers R2 Storage Write)`)
        // so account-level R2 grants on the same host token collapse into one policy.
        yield* token.bind`R2(Workers R2 Storage Write)`({
          policies: [tempCredentialsPolicy(accountId)],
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
