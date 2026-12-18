import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import { isGeneratedName, jsonEqual, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Where the issuer's signing keys come from. */
export type FederationIssuerJwks =
  | {
      /** Read from the issuer's own OpenID discovery document. */
      type: "discovery";
      /** A base URL to discover from, when it is not the issuer URL. */
      discoveryBase?: string;
      /** A PEM CA certificate to trust when fetching, for a private issuer. */
      caCertPem?: string;
    }
  | {
      /** Fetched from a JWKS URL you name. */
      type: "url";
      /** The JWKS URL. */
      url: string;
      /** A PEM CA certificate to trust when fetching, for a private issuer. */
      caCertPem?: string;
    }
  | {
      /** The keys themselves, for an issuer Anthropic cannot reach. */
      type: "inline";
      /** The JSON Web Keys. */
      keys: Array<Record<string, unknown>>;
    };

export interface FederationIssuerProps {
  /**
   * The issuer's name, unique in the organization. If omitted, a unique
   * name is generated from the stack, stage and logical ID. Renaming
   * updates the issuer in place.
   */
  name?: string;
  /**
   * The issuer URL: the exact `iss` claim of the tokens it signs
   * (`https://token.actions.githubusercontent.com` for GitHub Actions).
   */
  issuerUrl: string;
  /**
   * Where the issuer's signing keys come from.
   * @default { type: "discovery" }
   */
  jwks?: FederationIssuerJwks;
  /**
   * Refuse a token whose `jti` was seen before, so a captured token cannot
   * be replayed.
   * @default false
   */
  checkJti?: boolean;
  /**
   * The longest a token may be valid for, from `iat` to `exp`, in seconds.
   * @default the API's limit
   */
  maxJwtLifetimeSeconds?: number;
}

export interface FederationIssuerAttributes {
  /** The issuer's id (`fdis_…`). */
  federationIssuerId: string;
  /** The issuer's name. */
  name: string;
  /** The issuer URL. */
  issuerUrl: string;
  /** When the issuer was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link FederationIssuer.lookup}: find an issuer this stack doesn't manage. */
export interface FederationIssuerLookup {
  /** The issuer's id (`fdis_…`). */
  federationIssuerId: string;
}

export interface FederationIssuer extends Resource<
  "Anthropic.FederationIssuer",
  FederationIssuerProps,
  FederationIssuerAttributes,
  never,
  Providers,
  FederationIssuerLookup
> {}

/**
 * A federation issuer: an identity provider whose signed tokens your
 * organization accepts. Register the issuer your workloads already have,
 * such as GitHub Actions, a cloud's metadata server, or a Kubernetes
 * cluster, and they can authenticate to the Claude API with no stored key.
 *
 * An issuer grants nothing alone. A {@link FederationRule} says which of
 * its tokens may act as which {@link ServiceAccount}.
 *
 * An organization usually has one issuer per identity provider, shared by
 * every stack. Declare it once, with `RemovalPolicy.retain()`, so
 * destroying one stack never breaks another.
 *
 * Managing issuers takes an OAuth access token with the `org:admin` scope
 * (`authToken` in the Anthropic profile, or `ANTHROPIC_AUTH_TOKEN`).
 * Destroying the resource archives the issuer: the API has no delete.
 * @see https://platform.claude.com/docs/en/manage-claude/workload-identity-federation
 *
 * ### Registering an issuer
 * **Example:** GitHub Actions
 * ```typescript
 * const github = yield* Anthropic.FederationIssuer("GitHub", {
 *   issuerUrl: "https://token.actions.githubusercontent.com",
 * }).pipe(RemovalPolicy.retain());
 * ```
 *
 * **Example:** A private cluster, with its keys given inline
 * ```typescript
 * const cluster = yield* Anthropic.FederationIssuer("Cluster", {
 *   issuerUrl: "https://kubernetes.default.svc.cluster.local",
 *   jwks: { type: "inline", keys: clusterJwks.keys },
 *   checkJti: true,
 * });
 * ```
 *
 * @resource
 * @product Workload Identity
 */
export const FederationIssuer = Resource<FederationIssuer>("Anthropic.FederationIssuer");

const toAttributes = (issuer: organizations.FederationIssuer): FederationIssuerAttributes => ({
  federationIssuerId: issuer.id,
  name: issuer.name,
  issuerUrl: issuer.issuer_url,
  createdAt: issuer.created_at,
});

const toWireJwks = (jwks: FederationIssuerJwks | undefined): organizations.FederationIssuerJwks => {
  if (jwks === undefined || jwks.type === "discovery") {
    return {
      type: "discovery",
      discovery_base: jwks?.discoveryBase,
      ca_cert_pem: jwks?.caCertPem,
    };
  }
  if (jwks.type === "url") return { type: "url", url: jwks.url, ca_cert_pem: jwks.caCertPem };
  return { type: "inline", keys: jwks.keys };
};

/** An active issuer by id; `undefined` when it is missing or archived. */
const observeIssuer = (federationIssuerId: string) =>
  organizations.getFederationIssuer({ federation_issuer_id: federationIssuerId }).pipe(
    Effect.map((issuer): organizations.FederationIssuer | undefined =>
      issuer.archived_at === null ? issuer : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asOAuth,
  );

const findByName = (name: string) =>
  organizations.listFederationIssuers.items({}).pipe(
    Stream.filter((issuer) => issuer.name === name && issuer.archived_at === null),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asOAuth,
  );

export const FederationIssuerProvider = () =>
  Provider.effect(
    FederationIssuer,
    Effect.gen(function* () {
      return {
        stables: ["federationIssuerId", "createdAt"],
        lookup: Effect.fn(function* ({ federationIssuerId }) {
          const issuer = yield* observeIssuer(federationIssuerId);
          return issuer === undefined ? undefined : toAttributes(issuer);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const issuer =
            output !== undefined
              ? yield* observeIssuer(output.federationIssuerId)
              : yield* findByName(name);
          if (issuer === undefined) return undefined;
          const attrs = toAttributes(issuer);
          // An issuer has no metadata to stamp: one this stack has no
          // record of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name);
          const jwks = toWireJwks(news.jwks);

          // Observe — the id in state, else the active issuer of this name.
          let issuer =
            output !== undefined
              ? yield* observeIssuer(output.federationIssuerId)
              : yield* findByName(name);

          // Ensure
          if (issuer === undefined) {
            yield* session.note(`Creating federation issuer ${name}...`);
            issuer = yield* organizations
              .createFederationIssuer({
                name,
                issuer_url: news.issuerUrl,
                jwks,
                check_jti: news.checkJti,
                max_jwt_lifetime_seconds: news.maxJwtLifetimeSeconds,
              })
              .pipe(asOAuth);
          }

          // Sync — every setting, against what the API reports.
          if (
            issuer.name !== name ||
            issuer.issuer_url !== news.issuerUrl ||
            !jsonEqual(issuer.jwks, jwks) ||
            (news.checkJti !== undefined && issuer.check_jti !== news.checkJti) ||
            (news.maxJwtLifetimeSeconds !== undefined &&
              issuer.max_jwt_lifetime_seconds !== news.maxJwtLifetimeSeconds)
          ) {
            issuer = yield* organizations
              .updateFederationIssuer({
                federation_issuer_id: issuer.id,
                name,
                issuer_url: news.issuerUrl,
                jwks,
                check_jti: news.checkJti,
                max_jwt_lifetime_seconds: news.maxJwtLifetimeSeconds,
              })
              .pipe(asOAuth);
          }
          return toAttributes(issuer);
        }),
        // The API has no delete: archiving is as far as an issuer goes.
        delete: Effect.fn(function* ({ output }) {
          const issuer = yield* observeIssuer(output.federationIssuerId);
          if (issuer === undefined) return;
          yield* organizations
            .archiveFederationIssuer({ federation_issuer_id: output.federationIssuerId })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(organizations.listFederationIssuers.items({})).pipe(
            asOAuth,
          );
          return Array.from(all)
            .filter((issuer) => issuer.archived_at === null && isGeneratedName(issuer.name))
            .map(toAttributes);
        }),
      };
    }),
  );
