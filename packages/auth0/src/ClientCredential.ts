import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { currentTenant, ProtectedAuth0Object } from "./internal/Tenant.ts";
import { isAlchemyManaged } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * The kind of credential: `public_key` (a public key or certificate for
 * Private Key JWT authentication and JWT-secured authorization requests),
 * `x509_cert` (a CA-signed certificate for mTLS) or `cert_subject_dn` (a
 * certificate's Subject DN, or a self-signed certificate, for mTLS).
 */
export type ClientCredentialType = "public_key" | "x509_cert" | "cert_subject_dn";

/** Algorithm a `public_key` credential signs with. */
export type ClientCredentialAlgorithm = "RS256" | "RS384" | "PS256";

export interface ClientCredentialProps {
  /**
   * Client ID of the application the credential belongs to, e.g. a
   * {@link Client}'s `clientId`. Changing it replaces the credential.
   */
  clientId: string;
  /** The kind of credential. Changing it replaces the credential. */
  credentialType: ClientCredentialType;
  /** Friendly name of the credential. Changing it replaces the credential. */
  name?: string;
  /**
   * The PEM-encoded public key (SPKI or PKCS#1) or X.509 certificate.
   * Required for `public_key` and `x509_cert`; for `cert_subject_dn`, give
   * either `pem` (a self-signed certificate) or `subjectDn`. Changing it
   * replaces the credential.
   */
  pem?: string;
  /**
   * Algorithm of a `public_key` credential. Changing it replaces the
   * credential.
   * @default "RS256"
   */
  alg?: ClientCredentialAlgorithm;
  /**
   * Subject Distinguished Name of the client certificate, for a
   * `cert_subject_dn` credential without `pem`. Changing it replaces the
   * credential.
   */
  subjectDn?: string;
  /**
   * Take the expiry of a `public_key` credential from the certificate in
   * `pem`. Changing it replaces the credential.
   * @default false
   */
  parseExpiryFromCert?: boolean;
  /**
   * When the credential expires (ISO 8601), e.g. `2027-01-01T00:00:00Z`.
   * The only setting that updates in place. Removing it makes the credential
   * never expire (unless `parseExpiryFromCert` set its expiry).
   * @default never expires
   */
  expiresAt?: string;
  /**
   * Key ID of a `public_key` credential: the `kid` header of the JWTs the
   * application signs. 10 to 64 characters of `[0-9a-zA-Z-_]`. Changing it
   * replaces the credential.
   * @default the key's JWK thumbprint (RFC 7638)
   */
  kid?: string;
}

export interface ClientCredentialAttributes {
  /** Client ID of the application the credential belongs to. */
  clientId: string;
  /** ID of the credential (`cred_…`). */
  credentialId: string;
  /** The kind of credential. */
  credentialType: string;
  /** Friendly name of the credential. */
  name: string | undefined;
  /** Key ID of a `public_key` credential. */
  kid: string | undefined;
  /** Algorithm of a `public_key` credential. */
  alg: string | undefined;
  /** Subject DN of a certificate credential. */
  subjectDn: string | undefined;
  /** SHA-256 thumbprint of an `x509_cert` credential's certificate (base64url). */
  thumbprint: string | undefined;
  /** When the credential expires (ISO 8601), or `undefined` when it never does. */
  expiresAt: string | undefined;
  /** When the credential was created (ISO 8601). */
  createdAt: string | undefined;
}

export type ClientCredential = Resource<
  "Auth0.ClientCredential",
  ClientCredentialProps,
  ClientCredentialAttributes,
  never,
  Providers
>;

/**
 * A credential registered on an application ({@link Client}): a public key
 * for Private Key JWT client authentication and JWT-secured authorization
 * requests (`public_key`), or a certificate for mTLS client authentication
 * (`x509_cert`, `cert_subject_dn`).
 *
 * Auth0 stores only the public half: keep the private key in your
 * application's secrets. Registering a credential doesn't switch the
 * application to it; the application's `client_authentication_methods` or
 * `signed_request_object` settings select the credentials it uses. An
 * application holds at most two credentials, so rotating a key (a
 * replacement: the new credential is created before the old one is
 * deleted) needs a free slot.
 *
 * Only `expiresAt` updates in place; every other change replaces the
 * credential. A credential belongs to its application: `alchemy nuke`
 * lists it only on applications Alchemy created, and credentials of the
 * application the deploy authenticates as are never changed or deleted.
 *
 * @see https://auth0.com/docs/get-started/applications/configure-private-key-jwt
 *
 * ### Private Key JWT
 * **Example:** Register a service's public key
 * ```typescript
 * const service = yield* Auth0.Client("Service", {
 *   appType: "non_interactive",
 *   grantTypes: ["client_credentials"],
 * });
 * const key = yield* Auth0.ClientCredential("ServiceKey", {
 *   clientId: service.clientId,
 *   credentialType: "public_key",
 *   name: "service-2027",
 *   pem: publicKeyPem,
 *   expiresAt: "2027-12-31T23:59:59Z",
 * });
 * // Sign client assertions with the private key and key.kid as the JWT `kid`.
 * ```
 *
 * **Example:** A key with its own key ID and an expiry read from its certificate
 * ```typescript
 * yield* Auth0.ClientCredential("ServiceCert", {
 *   clientId: service.clientId,
 *   credentialType: "public_key",
 *   pem: certificatePem,
 *   parseExpiryFromCert: true,
 *   kid: "service-key-2027",
 * });
 * ```
 *
 * ### mTLS
 * **Example:** A CA-signed client certificate
 * ```typescript
 * yield* Auth0.ClientCredential("ServiceMtls", {
 *   clientId: service.clientId,
 *   credentialType: "x509_cert",
 *   pem: certificatePem,
 * });
 * ```
 *
 * **Example:** Trust any certificate with this Subject DN
 * ```typescript
 * yield* Auth0.ClientCredential("ServiceDn", {
 *   clientId: service.clientId,
 *   credentialType: "cert_subject_dn",
 *   subjectDn: "CN=service.example.com,O=Example",
 * });
 * ```
 *
 * @resource
 * @product Applications
 */
export const ClientCredential = Resource<ClientCredential>("Auth0.ClientCredential");

type ObservedCredential =
  | auth0.ClientCredential
  | auth0.GetClientCredentialResponseContent
  | auth0.PostClientCredentialResponseContent
  | auth0.PatchClientCredentialResponseContent;

const PAGE_SIZE = 100;

/** An ISO 8601 timestamp in one canonical form, so `…Z` and `….000Z` compare equal. */
const canonicalTime = (time: string | null | undefined): string | undefined => {
  if (time === undefined || time === null) return undefined;
  const parsed = new Date(time);
  return Number.isNaN(parsed.getTime()) ? time : parsed.toISOString();
};

const toAttrs = (clientId: string, credential: ObservedCredential): ClientCredentialAttributes => ({
  clientId,
  credentialId: credential.id ?? "",
  credentialType: credential.credential_type ?? "",
  name: credential.name,
  kid: credential.kid,
  alg: credential.alg,
  subjectDn: credential.subject_dn,
  thumbprint: credential.thumbprint_sha256,
  expiresAt: canonicalTime(credential.expires_at),
  createdAt: credential.created_at,
});

/**
 * What identifies the credential among the application's: the key ID of a
 * public key (given, or the JWK thumbprint Auth0 derives), the certificate
 * thumbprint of an `x509_cert`, the Subject DN of a `cert_subject_dn`.
 */
type CredentialIdentity =
  | { readonly type: "public_key"; readonly kid: string }
  | { readonly type: "x509_cert"; readonly thumbprint: string }
  | {
      readonly type: "cert_subject_dn";
      readonly name: string | undefined;
      readonly subjectDn: string | undefined;
    };

/**
 * The identity a credential's props claim. Auth0 derives a public key's
 * `kid` from its RFC 7638 JWK thumbprint and an `x509_cert`'s thumbprint
 * from the SHA-256 of the certificate, so both are computed from `pem`.
 */
const identityOf = (props: ClientCredentialProps) =>
  Effect.sync((): CredentialIdentity | undefined => {
    try {
      if (props.credentialType === "public_key") {
        if (props.kid !== undefined) return { type: "public_key", kid: props.kid };
        if (props.pem === undefined) return undefined;
        const jwk = createPublicKey(props.pem).export({ format: "jwk" });
        const members =
          jwk.kty === "RSA"
            ? { e: jwk.e, kty: jwk.kty, n: jwk.n }
            : { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
        return {
          type: "public_key",
          kid: createHash("sha256").update(JSON.stringify(members)).digest("base64url"),
        };
      }
      if (props.credentialType === "x509_cert") {
        if (props.pem === undefined) return undefined;
        return {
          type: "x509_cert",
          thumbprint: createHash("sha256")
            .update(new X509Certificate(props.pem).raw)
            .digest("base64url"),
        };
      }
      return { type: "cert_subject_dn", name: props.name, subjectDn: props.subjectDn };
    } catch {
      // A PEM Node can't parse has no identity to find: Auth0 says what is wrong with it.
      return undefined;
    }
  });

const hasIdentity = (credential: ObservedCredential, identity: CredentialIdentity): boolean => {
  if (credential.credential_type !== identity.type) return false;
  switch (identity.type) {
    case "public_key":
      return credential.kid === identity.kid;
    case "x509_cert":
      return credential.thumbprint_sha256 === identity.thumbprint;
    case "cert_subject_dn":
      return (
        credential.name === identity.name &&
        (identity.subjectDn === undefined || credential.subject_dn === identity.subjectDn)
      );
  }
};

/** The application's credentials; `[]` when the application is gone. */
const listCredentials = (clientId: string) =>
  auth0.getCredentials({ client_id: clientId }).pipe(
    Effect.map((credentials) => [...credentials] as ObservedCredential[]),
    Effect.catchTag("ClientNotFound", () => Effect.succeed([] as ObservedCredential[])),
  );

const getById = (clientId: string, credentialId: string) =>
  auth0.getCredentialsByCredentialId({ client_id: clientId, credential_id: credentialId }).pipe(
    Effect.map((credential) => credential as ObservedCredential),
    Effect.catchTag(["ClientCredentialNotFound", "ClientNotFound"], () => Effect.undefined),
  );

/** By the ID in state, else by the identity the props claim. */
const observe = Effect.fn(function* (
  props: ClientCredentialProps,
  output: ClientCredentialAttributes | undefined,
) {
  if (output !== undefined && output.clientId === props.clientId) {
    const byId = yield* getById(props.clientId, output.credentialId);
    if (byId !== undefined) return byId;
  }
  const identity = yield* identityOf(props);
  if (identity === undefined) return undefined;
  return (yield* listCredentials(props.clientId)).find((credential) =>
    hasIdentity(credential, identity),
  );
});

/** Credentials of the application the deploy authenticates as are never Alchemy's. */
const refuseOwnClient = Effect.fn(function* (clientId: string) {
  const tenant = yield* currentTenant;
  if (tenant.clientId !== undefined && clientId === tenant.clientId) {
    return yield* new ProtectedAuth0Object({
      message: `Refusing to change the credentials of Auth0 client ${clientId}: it is the application this deploy authenticates as.`,
    });
  }
});

/** Whether the application carries Alchemy's markers (and is not the deploy's own). */
const isOwnedClient = Effect.fn(function* (clientId: string) {
  const tenant = yield* currentTenant;
  if (tenant.clientId !== undefined && clientId === tenant.clientId) return false;
  const client = yield* auth0
    .getClient({ id: clientId, fields: "client_id,client_metadata", include_fields: true })
    .pipe(Effect.catchTag("ClientNotFound", () => Effect.undefined));
  return client !== undefined && isAlchemyManaged(client.client_metadata);
});

// Without `include_totals`, every page is a bare array of clients.
const ownedClientIds = Effect.gen(function* () {
  const tenant = yield* currentTenant;
  const clients = yield* auth0.getClients
    .items({ per_page: PAGE_SIZE, fields: "client_id,client_metadata", include_fields: true })
    .pipe(Stream.runCollect);
  return (Array.from(clients) as auth0.Client[])
    .filter(
      (client) =>
        client.client_id !== undefined &&
        client.client_id !== tenant.clientId &&
        isAlchemyManaged(client.client_metadata),
    )
    .map((client) => client.client_id!);
});

/** Every prop but `expiresAt`: changing one replaces the credential. */
const REPLACING_PROPS = [
  "clientId",
  "credentialType",
  "name",
  "pem",
  "alg",
  "subjectDn",
  "parseExpiryFromCert",
  "kid",
] as const satisfies ReadonlyArray<keyof ClientCredentialProps>;

/** The props that can't change in place, compared as Auth0 would see them. */
const replacedBy = (
  props: ClientCredentialProps,
): Record<(typeof REPLACING_PROPS)[number], unknown> => ({
  clientId: props.clientId,
  credentialType: props.credentialType,
  name: props.name,
  pem: props.pem?.trim(),
  alg: props.alg,
  subjectDn: props.subjectDn,
  parseExpiryFromCert: props.parseExpiryFromCert ?? false,
  kid: props.kid,
});

export const ClientCredentialProvider = () =>
  Provider.succeed(ClientCredential, {
    stables: ["clientId", "credentialId", "credentialType", "kid", "thumbprint", "createdAt"],
    // A credential is deleted before its application.
    nuke: { dependsOn: ["Auth0.Client"] },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // Only `expiresAt` updates in place. An application keeps its client
      // ID across updates: an unresolved one is a new application.
      if (!isResolved(news.clientId)) return { action: "replace" } as const;
      // An application holds a key once: on the same one, a credential that
      // keeps its key (or may, while unknown at plan time) would be taken as
      // its own replacement, so the old one goes first.
      const sameClient = news.clientId === olds.clientId;
      if (REPLACING_PROPS.some((key) => !isResolved<unknown>(news[key]))) {
        return { action: "replace", deleteFirst: sameClient } as const;
      }
      const next = replacedBy(news as ClientCredentialProps);
      const prev = replacedBy(olds);
      if (REPLACING_PROPS.some((key) => next[key] !== prev[key])) {
        const identity = yield* identityOf(news as ClientCredentialProps);
        const keepsKey =
          identity !== undefined &&
          output !== undefined &&
          hasIdentity(
            {
              credential_type: output.credentialType as ObservedCredential["credential_type"],
              name: output.name,
              kid: output.kid,
              thumbprint_sha256: output.thumbprint,
              subject_dn: output.subjectDn,
            },
            identity,
          );
        return { action: "replace", deleteFirst: sameClient && keepsKey } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output, previous }) {
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: only a string client ID is an identity.
      const props =
        output !== undefined
          ? ({ ...olds, clientId: output.clientId } as ClientCredentialProps)
          : olds !== undefined && typeof olds.clientId === "string"
            ? olds
            : undefined;
      if (props === undefined) return undefined;
      const found = yield* observe(props, output);
      if (found === undefined) return undefined;
      const attrs = toAttrs(props.clientId, found);
      // In state, or the generation being replaced.
      if (output !== undefined || previous?.credentialId === attrs.credentialId) return attrs;
      // Found without state: ours only when its application is.
      return (yield* isOwnedClient(props.clientId)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const all: ClientCredentialAttributes[] = [];
      for (const clientId of yield* ownedClientIds) {
        for (const credential of yield* listCredentials(clientId)) {
          if (credential.id !== undefined) all.push(toAttrs(clientId, credential));
        }
      }
      return all;
    }),

    reconcile: Effect.fn(function* ({ news, olds, output }) {
      yield* refuseOwnClient(news.clientId);
      const expiresAt = canonicalTime(news.expiresAt);

      // Observe: by the ID in state, else by the key, certificate or Subject DN.
      let credential = yield* observe(news, output);

      // Ensure: create it. The same key twice answers 400: observe it.
      if (credential === undefined) {
        const body = {
          client_id: news.clientId,
          credential_type: news.credentialType,
          ...(news.name !== undefined ? { name: news.name } : {}),
          ...(news.pem !== undefined ? { pem: news.pem } : {}),
          ...(news.alg !== undefined ? { alg: news.alg } : {}),
          ...(news.subjectDn !== undefined ? { subject_dn: news.subjectDn } : {}),
          ...(news.parseExpiryFromCert !== undefined
            ? { parse_expiry_from_cert: news.parseExpiryFromCert }
            : {}),
          ...(expiresAt !== undefined ? { expires_at: expiresAt } : {}),
          ...(news.kid !== undefined ? { kid: news.kid } : {}),
        };
        credential = yield* auth0.postCredentials(body).pipe(
          Effect.map((created) => created as ObservedCredential),
          Effect.catchTag("ClientCredentialAlreadyExists", (conflict) =>
            observe(news, undefined).pipe(
              Effect.flatMap((found) =>
                found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
              ),
            ),
          ),
        );
      }

      // Sync the expiry, the one setting that updates in place. Left out,
      // it is cleared only when an earlier deploy set it (an expiry read
      // from the certificate stays).
      const wantExpiry =
        expiresAt !== undefined
          ? expiresAt
          : olds?.expiresAt !== undefined && news.parseExpiryFromCert !== true
            ? null
            : undefined;
      if (
        wantExpiry !== undefined &&
        (wantExpiry ?? undefined) !== canonicalTime(credential.expires_at)
      ) {
        credential = yield* auth0.patchCredentialsByCredentialId({
          client_id: news.clientId,
          credential_id: credential.id!,
          expires_at: wantExpiry,
        });
      }
      return toAttrs(news.clientId, credential);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* refuseOwnClient(output.clientId);
      // Auth0 answers 204 for a credential that is already gone, and
      // `inexistent_client` when its application is.
      yield* auth0
        .deleteCredentialsByCredentialId({
          client_id: output.clientId,
          credential_id: output.credentialId,
        })
        .pipe(Effect.catchTag("ClientNotFound", () => Effect.void));
    }),
  });
