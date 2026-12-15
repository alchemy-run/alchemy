import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { Credentials } from "@distilled.cloud/cloudflare/Credentials";
import * as hyperdrive from "@distilled.cloud/cloudflare/hyperdrive";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { CloudflareBillingUnavailable } from "./Util.ts";

/**
 * Cloudflare's signed authorization to bill a new database to the deploying
 * Cloudflare account. It is short-lived, so it is minted right before the
 * create call. Imported dynamically, so only stacks that set
 * `cloudflareBilling` load `@alchemy.run/cloudflare`.
 */
export const signCloudflareBilling = Effect.gen(function* () {
  const environment = yield* Effect.serviceOption(CloudflareEnvironment);
  const credentials = yield* Effect.serviceOption(Credentials);
  if (Option.isNone(environment) || Option.isNone(credentials)) {
    return yield* new CloudflareBillingUnavailable({
      message:
        "`cloudflareBilling` needs Cloudflare credentials. Add `Cloudflare.providers()` to the stack's providers.",
    });
  }
  const { accountId } = yield* environment.value;
  const signature = yield* hyperdrive
    .createDatabaseSignature({ accountId })
    .pipe(Effect.provideService(Credentials, credentials.value));
  return {
    cloudflare_account_id: signature.accountId,
    cloudflare_timestamp: signature.timestamp,
    cloudflare_signature:
      typeof signature.signature === "string"
        ? Redacted.make(signature.signature)
        : signature.signature,
  };
});
