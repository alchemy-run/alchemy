import * as iam from "@distilled.cloud/gcp/iam_v1";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";
import { certificateBody, encodePublicKeyData } from "./internal.ts";

export type ServiceAccountKeyProps = {
  /**
   * Email of the service account the key belongs to. Changing it replaces
   * the key.
   */
  serviceAccount: string;
  /**
   * User-managed X.509 v3 RSA public key certificate to upload
   * (`-----BEGIN CERTIFICATE-----...-----END CERTIFICATE-----` PEM or
   * base64-encoded PEM). When set, Alchemy uploads the certificate via
   * `iam.uploadProjectsServiceAccountsKeys` instead of generating a
   * Google-managed private key, so no private key is generated or stored in
   * state (`privateKey` is `undefined`). Changing it replaces the key.
   * A key the account already holds with this certificate is taken over
   * only with `adopt(true)` (or `--adopt`).
   */
  publicKeyData?: string;
};

export type ServiceAccountKey = Resource<
  "GCP.IAM.ServiceAccountKey",
  ServiceAccountKeyProps,
  {
    /** Full resource name `projects/{project}/serviceAccounts/{email}/keys/{keyId}`. */
    name: string;
    /** Email of the service account the key belongs to. */
    serviceAccount: string;
    /** The key's `private_key_id` (the trailing key ID segment of `name`). */
    privateKeyId: string;
    /**
     * The key's PKCS #8 PEM private key. Google returns it only when the key
     * is created, so it lives in Alchemy's state. `undefined` when
     * `publicKeyData` is set.
     */
    privateKey: Redacted.Redacted<string> | undefined;
  },
  never,
  Providers
>;

/**
 * A key for a Google Cloud IAM service account, for code that runs outside
 * GCP and has to sign as the account.
 *
 * Prefer running as the service account (Cloud Run, Cloud Functions, GKE
 * Workload Identity) where you can: a key is a long-lived secret. Some
 * organizations block key creation with the
 * `iam.disableServiceAccountKeyCreation` policy.
 *
 * ### Creating a Key
 * **Example:** Key for a service account
 * ```typescript
 * const account = yield* GCP.IAM.ServiceAccount("Ci", {});
 * const key = yield* GCP.IAM.ServiceAccountKey("CiKey", {
 *   serviceAccount: account.email,
 * });
 * ```
 *
 * ### Uploading a Public Key
 * **Example:** Upload a user-managed X.509 certificate
 * ```typescript
 * const account = yield* GCP.IAM.ServiceAccount("Ci", {});
 * const key = yield* GCP.IAM.ServiceAccountKey("CiUploadedKey", {
 *   serviceAccount: account.email,
 *   publicKeyData: "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
 * });
 * ```
 *
 * @resource
 * @category IAM
 */
export const ServiceAccountKey = Resource<ServiceAccountKey>("GCP.IAM.ServiceAccountKey");

export class ServiceAccountKeyInvalid extends Data.TaggedError("GCP.IAM.ServiceAccountKeyInvalid")<{
  resourceName: string;
}> {}

/** The fields of a `TYPE_GOOGLE_CREDENTIALS_FILE` key that callers need. */
const decodeKeyFile = (name: string, privateKeyData: string) =>
  Effect.try({
    try: () => {
      const file = JSON.parse(Buffer.from(privateKeyData, "base64").toString("utf8")) as {
        private_key_id: string;
        private_key: string;
      };
      return { privateKeyId: file.private_key_id, privateKey: Redacted.make(file.private_key) };
    },
    // The cause can quote key material, so it is not attached.
    catch: () => new ServiceAccountKeyInvalid({ resourceName: name }),
  });

const getKey = (name: string) =>
  iam
    .getProjectsServiceAccountsKeys({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** An uploaded key's attributes; Google never holds its private half. */
const uploadedKeyAttrs = (name: string, serviceAccount: string) => {
  // `name` is `projects/{project}/serviceAccounts/{email}/keys/{keyId}`.
  const privateKeyId = /\/keys\/([^/\s]+)$/.exec(name)?.[1];
  return privateKeyId === undefined
    ? Effect.fail(new ServiceAccountKeyInvalid({ resourceName: name }))
    : Effect.succeed({ name, serviceAccount, privateKeyId, privateKey: undefined });
};

/** The account's user-managed key whose certificate is `publicKeyData`. */
const findUploadedKey = Effect.fn(function* (serviceAccount: string, publicKeyData: string) {
  const wanted = yield* certificateBody(publicKeyData);
  // With the `-` project wildcard a missing account is a 403, not a 404.
  // Either way it holds no key; reconcile surfaces the error.
  const listed = yield* iam
    .listProjectsServiceAccountsKeys({
      name: `projects/-/serviceAccounts/${serviceAccount}`,
      keyTypes: ["USER_MANAGED"],
    })
    .pipe(Effect.catchTag(["NotFound", "Forbidden"], () => Effect.undefined));
  for (const { name } of listed?.keys ?? []) {
    if (name === undefined) continue;
    // Only `get` returns the public key, and only when asked for it.
    const key = yield* iam
      .getProjectsServiceAccountsKeys({ name, publicKeyType: "TYPE_X509_PEM_FILE" })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
    if (key?.publicKeyData === undefined) continue;
    if ((yield* certificateBody(key.publicKeyData)) === wanted) {
      return yield* uploadedKeyAttrs(name, serviceAccount);
    }
  }
  return undefined;
});

export const ServiceAccountKeyProvider = () =>
  Provider.succeed(ServiceAccountKey, {
    stables: ["name", "serviceAccount", "privateKeyId", "privateKey"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined) return undefined;
      // A key is never updated in place (reconcile keeps the existing key),
      // so an account or certificate that is still unresolved, and may
      // differ once it resolves, replaces the key.
      if (
        !("serviceAccount" in news) ||
        !isResolved(news.serviceAccount) ||
        !isResolved(news.publicKeyData) ||
        news.serviceAccount !== olds.serviceAccount
      ) {
        return { action: "replace" as const };
      }
      const oldPublicKeyData =
        olds.publicKeyData !== undefined
          ? yield* encodePublicKeyData(olds.publicKeyData)
          : undefined;
      const newPublicKeyData =
        news.publicKeyData !== undefined
          ? yield* encodePublicKeyData(news.publicKeyData)
          : undefined;
      if (oldPublicKeyData !== newPublicKeyData) {
        return { action: "replace" as const };
      }
      return undefined;
    }),

    // A key carries no labels. A generated key's private half is only
    // returned on create, so only a key recorded in state can be read back.
    // An uploaded key is found by its certificate, but without state it may
    // not be ours.
    read: Effect.fn(function* ({ olds, output, previous }) {
      if (output !== undefined) {
        return (yield* getKey(output.name)) === undefined ? undefined : output;
      }
      if (olds.publicKeyData === undefined) return undefined;
      const found = yield* findUploadedKey(olds.serviceAccount, olds.publicKeyData);
      return found === undefined ? undefined : unownedUnlessPrevious(found, previous, "name");
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Observe: keep the key we made while it still exists.
      if (output !== undefined && (yield* getKey(output.name)) !== undefined) return output;

      const parent = `projects/-/serviceAccounts/${news.serviceAccount}`;

      // Ensure. A new account is eventually consistent: key creation and upload
      // can 404 for a few seconds after the account is created.
      if (news.publicKeyData !== undefined) {
        const publicKeyData = yield* encodePublicKeyData(news.publicKeyData);
        const key = yield* iam
          .uploadProjectsServiceAccountsKeys({
            name: parent,
            publicKeyData,
          })
          .pipe(
            Effect.retry({
              while: (error) => error._tag === "NotFound",
              schedule: Schedule.exponential("500 millis"),
              times: 8,
            }),
          );
        return yield* uploadedKeyAttrs(key.name ?? "", news.serviceAccount);
      }

      const key = yield* iam
        .createProjectsServiceAccountsKeys({
          privateKeyType: "TYPE_GOOGLE_CREDENTIALS_FILE",
          name: parent,
        })
        .pipe(
          Effect.retry({
            while: (error) => error._tag === "NotFound",
            schedule: Schedule.exponential("500 millis"),
            times: 8,
          }),
        );
      const name = key.name ?? "";
      return {
        name,
        serviceAccount: news.serviceAccount,
        // The key file is base64 JSON, decoded into the key's fields.
        ...(yield* decodeKeyFile(
          name,
          key.privateKeyData === undefined ? "" : Redacted.value(key.privateKeyData),
        )),
      };
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* iam
        .deleteProjectsServiceAccountsKeys({ name: output.name })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),
  });
