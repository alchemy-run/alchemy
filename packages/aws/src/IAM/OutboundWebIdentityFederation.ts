import * as iam from "@distilled.cloud/aws/iam";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";

export interface OutboundWebIdentityFederationProps {}

export interface OutboundWebIdentityFederation extends Resource<
  "AWS.IAM.OutboundWebIdentityFederation",
  OutboundWebIdentityFederationProps,
  {
    /**
     * The account's token issuer URL, e.g.
     * `https://<id>.tokens.sts.global.api.aws`. The `iss` of every token
     * `GetWebIdentityToken` returns in this account: a service outside AWS
     * trusts this issuer.
     */
    issuer: string;
  },
  never,
  Providers
> {}

/**
 * IAM outbound identity federation for the AWS account: once it is on, an
 * IAM role allowed `sts:GetWebIdentityToken` can get a signed JWT (OIDC)
 * whose `sub` is the role's ARN and whose issuer is the account's own
 * `issuer` URL. A service outside AWS that trusts the issuer (a Microsoft
 * Entra federated identity credential, a GCP workload identity pool, any
 * OIDC relying party) then accepts the role without a stored key.
 *
 * It is one setting per account. Declare it with
 * `RemovalPolicy.retain()` when several stacks share the account, so
 * destroying one stack doesn't turn it off for the others; deleting it turns
 * it off, and turning it on again gives the account new signing keys.
 *
 * @see https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_outbound.html
 *
 * ### Federating Roles Outside AWS
 * **Example:** Turn outbound federation on and read the issuer
 * ```typescript
 * const federation = yield* AWS.IAM.OutboundWebIdentityFederation(
 *   "OutboundFederation",
 *   {},
 * ).pipe(RemovalPolicy.retain());
 * // federation.issuer → "https://<id>.tokens.sts.global.api.aws"
 * ```
 *
 * @resource
 */
export const OutboundWebIdentityFederation = Resource<OutboundWebIdentityFederation>(
  "AWS.IAM.OutboundWebIdentityFederation",
);

/** IAM reported outbound federation on, but returned no issuer URL. */
export class OutboundWebIdentityFederationIssuerMissing extends Data.TaggedError(
  "OutboundWebIdentityFederationIssuerMissing",
)<{ readonly message: string }> {}

/** The issuer when the feature is on, else `undefined`. */
const observeIssuer = iam.getOutboundWebIdentityFederationInfo({}).pipe(
  Effect.map((info) => (info.JwtVendingEnabled === false ? undefined : info.IssuerIdentifier)),
  Effect.catchTag("FeatureDisabledException", () => Effect.succeed(undefined)),
);

export const OutboundWebIdentityFederationProvider = () =>
  Provider.succeed(OutboundWebIdentityFederation, {
    stables: ["issuer"],

    read: Effect.fn(function* () {
      const issuer = yield* observeIssuer;
      return issuer === undefined ? undefined : { issuer };
    }),

    // Account singleton: the setting, when it is on.
    list: Effect.fn(function* () {
      const issuer = yield* observeIssuer;
      return issuer === undefined ? [] : [{ issuer }];
    }),

    reconcile: Effect.fn(function* ({ session }) {
      // Observe, then ensure: enabling is the only mutable aspect, and a
      // concurrent enable is a race, not a failure.
      const observed = yield* observeIssuer;
      if (observed !== undefined) return { issuer: observed };
      const enabled = yield* iam
        .enableOutboundWebIdentityFederation({})
        .pipe(Effect.catchTag("FeatureEnabledException", () => Effect.succeed(undefined)));
      const issuer = enabled?.IssuerIdentifier ?? (yield* observeIssuer);
      if (issuer === undefined) {
        return yield* new OutboundWebIdentityFederationIssuerMissing({
          message: "IAM outbound identity federation is on but has no issuer URL",
        });
      }
      yield* session.note(issuer);
      return { issuer };
    }),

    delete: Effect.fn(function* () {
      yield* iam
        .disableOutboundWebIdentityFederation({})
        .pipe(Effect.catchTag("FeatureDisabledException", () => Effect.void));
    }),
  });
