import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { isInputObject } from "./internal/Input.ts";
import type { Providers } from "./Providers.ts";

/** What a connection key is for. */
export type ConnectionKeyUse = "signing" | "encryption";

/** Algorithms a connection's signing key can use. */
export type ConnectionKeySigningAlgorithm =
  | "RS256"
  | "RS384"
  | "RS512"
  | "PS256"
  | "PS384"
  | "ES256"
  | "ES384"
  | (string & {});

/** Key-management algorithms a connection's encryption key can use. */
export type ConnectionKeyEncryptionAlgorithm =
  | "RSA-OAEP-256"
  | "RSA-OAEP-384"
  | "RSA-OAEP-512"
  | "ECDH-ES"
  | "ECDH-ES+A128KW"
  | "ECDH-ES+A192KW"
  | "ECDH-ES+A256KW"
  | (string & {});

export interface ConnectionKeyProps {
  /**
   * ID of the `okta`, `oidc` or `samlp` connection, e.g. a
   * {@link Connection}'s `connectionId`. Changing it replaces the key.
   */
  connectionId: string;
  /**
   * Whether the key signs requests to the identity provider (Private Key
   * JWT, signed SAML requests) or decrypts the ID tokens it sends. Changing
   * it replaces the key.
   * @default "signing"
   */
  keyUse?: ConnectionKeyUse;
  /**
   * Algorithm of a signing key. Changing it replaces the key.
   * @default "RS256"
   */
  signingAlg?: ConnectionKeySigningAlgorithm;
  /**
   * Key-management algorithm of an encryption key. Changing it replaces
   * the key.
   */
  encryptionAlg?: ConnectionKeyEncryptionAlgorithm;
}

export interface ConnectionKeyAttributes {
  /** ID of the connection the key belongs to. */
  connectionId: string;
  /** Key ID (`kid`) of the connection's current key of this use. */
  kid: string;
  /** What the key is for. */
  keyUse: string;
  /** The key's algorithm. */
  algorithm: string | undefined;
  /** The key's public certificate (PEM), to register at the identity provider. */
  cert: string;
  /** The public certificate in PKCS#7 format. */
  pkcs: string | undefined;
  /** Fingerprint of the certificate. */
  fingerprint: string;
  /** Thumbprint of the certificate. */
  thumbprint: string;
}

export type ConnectionKey = Resource<
  "Auth0.ConnectionKey",
  ConnectionKeyProps,
  ConnectionKeyAttributes,
  never,
  Providers
>;

/**
 * The signing key of an `okta`, `oidc` or `samlp` enterprise connection:
 * the key Auth0 signs requests to the identity provider with when the
 * connection authenticates with Private Key JWT or signs SAML requests.
 * Register its public certificate (`cert`) at the identity provider.
 *
 * Auth0 provisions a connection's keys once and has no API to delete them:
 * they go with the connection. Destroying this resource forgets the key
 * and leaves it on the connection; a key that already exists is adopted.
 * Every prop replaces the key. Rotation is the {@link RotateConnectionKey}
 * binding; the attributes always describe the connection's current key.
 *
 * @see https://auth0.com/docs/authenticate/enterprise-connections/private-key-jwt-client-auth
 *
 * ### Provisioning a key
 * **Example:** A signing key for Private Key JWT on an OIDC connection
 * ```typescript
 * const idp = yield* Auth0.Connection("Partner", {
 *   strategy: "oidc",
 *   options: {
 *     type: "back_channel",
 *     client_id: partnerClientId,
 *     issuer: "https://idp.partner.example",
 *   },
 * });
 * const key = yield* Auth0.ConnectionKey("PartnerKey", {
 *   connectionId: idp.connectionId,
 *   signingAlg: "RS256",
 * });
 * // Register key.cert at the identity provider.
 * ```
 *
 * @resource
 * @product Enterprise Connections
 */
export const ConnectionKey = Resource<ConnectionKey>("Auth0.ConnectionKey");

type ObservedKey = auth0.ConnectionKey | auth0.PostConnectionsKeysResponseContentItem;

const useOf = (key: ObservedKey): string => key.key_use ?? "signing";

const toAttrs = (connectionId: string, key: ObservedKey): ConnectionKeyAttributes => ({
  connectionId,
  kid: key.kid,
  keyUse: useOf(key),
  algorithm: key.algorithm ?? undefined,
  cert: key.cert,
  pkcs: key.pkcs ?? undefined,
  fingerprint: key.fingerprint,
  thumbprint: key.thumbprint,
});

/** The connection's keys; `undefined` when the connection is gone. */
const getKeys = (connectionId: string) =>
  auth0.getKeys({ id: connectionId }).pipe(
    Effect.map((keys) => keys as ObservedKey[]),
    Effect.catchTag("ConnectionNotFound", () => Effect.undefined),
  );

/** The connection's current key of this use (a rotation keeps the next and previous ones). */
const keyOf = (keys: ReadonlyArray<ObservedKey>, use: string): ObservedKey | undefined => {
  const ofUse = keys.filter((key) => useOf(key) === use);
  return ofUse.find((key) => key.current === true) ?? ofUse[0];
};

export const ConnectionKeyProvider = () =>
  Provider.succeed(ConnectionKey, {
    stables: ["connectionId"],
    // Keys have no delete API and go with their connection: nuke has
    // nothing to delete.
    nuke: { skip: true },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // A key can't be changed: every prop replaces it. A connection keeps
      // its ID across updates, so an unresolved ID is a new connection.
      if (
        typeof news.connectionId !== "string" ||
        news.connectionId !== olds.connectionId ||
        (news.keyUse ?? "signing") !== (olds.keyUse ?? "signing") ||
        news.signingAlg !== olds.signingAlg ||
        news.encryptionAlg !== olds.encryptionAlg
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const connectionId = output?.connectionId ?? olds?.connectionId;
      if (connectionId === undefined) return undefined;
      const keys = yield* getKeys(connectionId);
      if (keys === undefined) return undefined;
      const key = keyOf(keys, output?.keyUse ?? olds?.keyUse ?? "signing");
      return key === undefined ? undefined : toAttrs(connectionId, key);
    }),

    // Keys are only ever the stack's through its state.
    list: Effect.fn(function* () {
      return [];
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const connectionId = news.connectionId;
      const use = news.keyUse ?? "signing";

      // Observe: the connection's current key of this use.
      const observed = yield* auth0.getKeys({ id: connectionId });
      let key = keyOf(observed as ObservedKey[], use);

      // Ensure: Auth0 provisions a connection's keys once. A concurrent
      // provision answers 409 (`ConnectionKeysAlreadyExist`): observe again.
      if (key === undefined) {
        const created = yield* auth0
          .postKeys({
            id: connectionId,
            ...(news.keyUse !== undefined ? { key_use: news.keyUse } : {}),
            ...(news.signingAlg !== undefined ? { signing_alg: news.signingAlg } : {}),
            ...(news.encryptionAlg !== undefined ? { encryption_alg: news.encryptionAlg } : {}),
          })
          .pipe(
            Effect.map((keys) => keys as ObservedKey[]),
            Effect.catchTag("ConnectionKeysAlreadyExist", () =>
              auth0.getKeys({ id: connectionId }).pipe(Effect.map((keys) => keys as ObservedKey[])),
            ),
          );
        key = keyOf(created, use);
      }
      if (key === undefined) {
        return yield* new ConnectionKeyMissing({
          message: `Auth0 provisioned no ${use} key on connection ${connectionId}`,
        });
      }
      return toAttrs(connectionId, key);
    }),

    // No delete API: the key stays on the connection and goes with it.
    delete: Effect.fn(function* () {}),
  });

/** Auth0 answered a key provision without a key of the requested use. */
export class ConnectionKeyMissing extends Data.TaggedError("Auth0.ConnectionKeyMissing")<{
  readonly message: string;
}> {}
