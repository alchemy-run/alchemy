import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  CERTIFICATE,
  CERTIFICATE_EXPIRES_AT,
  CERTIFICATE_SUBJECT_DN,
  CERTIFICATE_THUMBPRINT,
  PUBLIC_KEY_1,
  PUBLIC_KEY_1_KID,
  PUBLIC_KEY_2,
} from "./fixtures/client-credential-keys.ts";
import { auth0Api, auth0Applications } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:clientcredential", "live"];

/** An out-of-band call, retried while other suites drain the tenant's rate limit. */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

/** The application's credentials as Auth0 holds them, as sorted `<id> <type> <expiry>` strings. */
const credentialsOf = (clientId: string) =>
  distilled(
    auth0
      .getCredentials({ client_id: clientId })
      .pipe(
        Effect.map((credentials) =>
          credentials
            .map(
              (credential) =>
                `${credential.id} ${credential.credential_type} ${credential.expires_at ?? "-"}`,
            )
            .sort(),
        ),
      ),
  );

const clientGone = (clientId: string) =>
  distilled(
    auth0.getClient({ id: clientId }).pipe(
      Effect.as("found" as const),
      Effect.catchTag("ClientNotFound", () => Effect.succeed("gone" as const)),
    ),
  );

/** A Machine to Machine application (deployed in every step) and one credential on it. */
const app = (props: Omit<Auth0.ClientCredentialProps, "clientId">) =>
  Effect.gen(function* () {
    const client = yield* Auth0.Client("Service", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const credential = yield* Auth0.ClientCredential("Key", {
      clientId: client.clientId,
      ...props,
    });
    return { client, credential };
  });

test.provider(
  "register a public key, change and clear its expiry, rotate it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const key = { credentialType: "public_key", name: "primary", pem: PUBLIC_KEY_1 } as const;
      const first = yield* stack.deploy(app({ ...key, expiresAt: "2030-01-01T00:00:00Z" }));
      const { clientId } = first.client;
      const { credentialId } = first.credential;
      expect(credentialId.startsWith("cred_")).toBe(true);
      expect(first.credential).toMatchObject({
        clientId,
        credentialType: "public_key",
        name: "primary",
        kid: PUBLIC_KEY_1_KID,
        alg: "RS256",
        expiresAt: "2030-01-01T00:00:00.000Z",
      });
      expect(yield* credentialsOf(clientId)).toEqual([
        `${credentialId} public_key 2030-01-01T00:00:00.000Z`,
      ]);

      // The expiry updates in place.
      const second = yield* stack.deploy(app({ ...key, expiresAt: "2031-06-01T00:00:00.000Z" }));
      expect(second.credential.credentialId).toEqual(credentialId);
      expect(second.credential.expiresAt).toEqual("2031-06-01T00:00:00.000Z");
      expect(yield* credentialsOf(clientId)).toEqual([
        `${credentialId} public_key 2031-06-01T00:00:00.000Z`,
      ]);

      // Removing the expiry clears it.
      const third = yield* stack.deploy(app(key));
      expect(third.credential.credentialId).toEqual(credentialId);
      expect(third.credential.expiresAt).toBeUndefined();
      expect(yield* credentialsOf(clientId)).toEqual([`${credentialId} public_key -`]);

      // A new key with its own key ID replaces the credential: the old one is deleted.
      const fourth = yield* stack.deploy(
        app({ ...key, pem: PUBLIC_KEY_2, kid: "rotation-key-0002" }),
      );
      expect(fourth.credential.credentialId).not.toEqual(credentialId);
      expect(fourth.credential.kid).toEqual("rotation-key-0002");
      expect(yield* credentialsOf(clientId)).toEqual([
        `${fourth.credential.credentialId} public_key -`,
      ]);

      // Another name on the same key: Auth0 holds a key once per application,
      // so the replacement must not find the old credential and take it.
      const renamed = yield* stack.deploy(
        app({ ...key, name: "renamed", pem: PUBLIC_KEY_2, kid: "rotation-key-0002" }),
      );
      expect(renamed.credential.credentialId).not.toEqual(fourth.credential.credentialId);
      expect(renamed.credential.name).toEqual("renamed");
      expect(yield* credentialsOf(clientId)).toEqual([
        `${renamed.credential.credentialId} public_key -`,
      ]);

      // `list` walks the applications Alchemy created.
      const provider = yield* Provider.findProvider(Auth0.ClientCredential);
      const listed = yield* provider.list();
      expect(listed.map((credential) => credential.credentialId)).toContain(
        renamed.credential.credentialId,
      );

      yield* stack.destroy();
      expect(yield* clientGone(clientId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "register a certificate as a public key, then for mTLS by certificate and by Subject DN",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // A certificate's expiry is read from it.
      const first = yield* stack.deploy(
        app({ credentialType: "public_key", pem: CERTIFICATE, parseExpiryFromCert: true }),
      );
      const { clientId } = first.client;
      expect(first.credential.credentialType).toEqual("public_key");
      expect(first.credential.expiresAt).toEqual(CERTIFICATE_EXPIRES_AT);

      // Redeploying unchanged keeps the credential and its expiry.
      const same = yield* stack.deploy(
        app({ credentialType: "public_key", pem: CERTIFICATE, parseExpiryFromCert: true }),
      );
      expect(same.credential).toEqual(first.credential);

      // A new type replaces the credential.
      const second = yield* stack.deploy(
        app({ credentialType: "x509_cert", name: "mtls", pem: CERTIFICATE }),
      );
      expect(second.credential.credentialId).not.toEqual(first.credential.credentialId);
      expect(second.credential).toMatchObject({
        credentialType: "x509_cert",
        name: "mtls",
        thumbprint: CERTIFICATE_THUMBPRINT,
        expiresAt: CERTIFICATE_EXPIRES_AT,
      });
      expect(yield* credentialsOf(clientId)).toEqual([
        `${second.credential.credentialId} x509_cert ${CERTIFICATE_EXPIRES_AT}`,
      ]);

      const third = yield* stack.deploy(
        app({
          credentialType: "cert_subject_dn",
          name: "mtls-dn",
          subjectDn: CERTIFICATE_SUBJECT_DN,
        }),
      );
      expect(third.credential).toMatchObject({
        credentialType: "cert_subject_dn",
        name: "mtls-dn",
        subjectDn: CERTIFICATE_SUBJECT_DN,
      });
      expect(yield* credentialsOf(clientId)).toEqual([
        `${third.credential.credentialId} cert_subject_dn -`,
      ]);

      yield* stack.destroy();
      expect(yield* clientGone(clientId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);
