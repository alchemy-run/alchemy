import * as iam from "@distilled.cloud/gcp/iam_v1";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";
import { certificateBody, encodePublicKeyData } from "./internal.ts";

export type ServiceAccountPublicKeyProps = {
  /**
   * Email of the service account the key belongs to. Changing it replaces
   * the key.
   */
  serviceAccount: string;
  /**
   * The X.509 v3 certificate wrapping the RSA public key to upload, as PEM
   * (`-----BEGIN CERTIFICATE-----…`) or base64-encoded PEM. Its private key
   * stays with you: Alchemy never sees it. Changing the certificate replaces
   * the key; the same certificate re-encoded or re-wrapped does not.
   */
  publicKeyData: string;
};

export type ServiceAccountPublicKey = Resource<
  "GCP.IAM.ServiceAccountPublicKey",
  ServiceAccountPublicKeyProps,
  {
    /** Full resource name `projects/{project}/serviceAccounts/{email}/keys/{keyId}`. */
    name: string;
    /** Email of the service account the key belongs to. */
    serviceAccount: string;
    /**
     * The key's id, the last segment of `name`. Use it as the `kid` of the
     * JWTs you sign with the matching private key.
     */
    keyId: string;
    /** When the key becomes valid, from the certificate's `notBefore`. */
    validAfterTime: string | undefined;
    /** When the key stops being valid, from the certificate's `notAfter`. */
    validBeforeTime: string | undefined;
  },
  never,
  Providers
>;

/**
 * A user-managed key for a Google Cloud IAM service account, made by
 * uploading the certificate of a key pair you hold. Google keeps only the
 * public half, so no private key is generated or stored in Alchemy's state.
 *
 * Prefer running as the service account (Cloud Run, Cloud Functions, GKE
 * Workload Identity) or federating the host's own identity where you can: a
 * key is a long-lived secret, even one you generate yourself. Use an uploaded
 * key when the private key must stay in your own HSM or secret store, or when
 * the `iam.disableServiceAccountKeyCreation` policy blocks Google-generated
 * keys but allows uploads. To have Google generate the key pair instead, use
 * {@link ServiceAccountKey}.
 *
 * ### Uploading a Certificate
 * **Example:** Upload a certificate from config
 * ```typescript
 * const account = yield* GCP.IAM.ServiceAccount("Signer", {});
 * const key = yield* GCP.IAM.ServiceAccountPublicKey("SignerKey", {
 *   serviceAccount: account.email,
 *   publicKeyData: Config.string("SIGNER_CERT_PEM"),
 * });
 * // sign JWTs with your private key, using key.keyId as the `kid`
 * ```
 *
 * ### Rotating a Certificate
 * **Example:** Replace the key with a new certificate
 * ```typescript
 * const key = yield* GCP.IAM.ServiceAccountPublicKey("SignerKey", {
 *   serviceAccount: account.email,
 *   // was CERT_2026: the new key is uploaded, then the old one deleted
 *   publicKeyData: CERT_2027,
 * });
 * ```
 *
 * ### Adopting an Uploaded Key
 * **Example:** Take over a key uploaded outside Alchemy
 * ```typescript
 * const key = yield* GCP.IAM.ServiceAccountPublicKey("SignerKey", {
 *   serviceAccount: account.email,
 *   publicKeyData: CERT_PEM,
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @category IAM
 */
export const ServiceAccountPublicKey = Resource<ServiceAccountPublicKey>(
  "GCP.IAM.ServiceAccountPublicKey",
);

export class ServiceAccountPublicKeyInvalid extends Data.TaggedError(
  "GCP.IAM.ServiceAccountPublicKeyInvalid",
)<{
  resourceName: string;
}> {}

const getKey = (name: string) =>
  iam
    .getProjectsServiceAccountsKeys({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** Whether the account that owns the key `keyName` still exists. */
const accountExists = (keyName: string) =>
  iam.getProjectsServiceAccounts({ name: keyName.replace(/\/keys\/[^/]+$/, "") }).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

/** The attributes of an uploaded key, from the key Google returns. */
const attrsOf = (key: iam.ServiceAccountKey, serviceAccount: string) => {
  const name = key.name ?? "";
  // `name` is `projects/{project}/serviceAccounts/{email}/keys/{keyId}`.
  const keyId = /\/keys\/([^/\s]+)$/.exec(name)?.[1];
  return keyId === undefined
    ? Effect.fail(new ServiceAccountPublicKeyInvalid({ resourceName: name }))
    : Effect.succeed({
        name,
        serviceAccount,
        keyId,
        validAfterTime: key.validAfterTime,
        validBeforeTime: key.validBeforeTime,
      });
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
    // Only `get` returns the certificate, and only when asked for it.
    const key = yield* iam
      .getProjectsServiceAccountsKeys({ name, publicKeyType: "TYPE_X509_PEM_FILE" })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
    if (key?.publicKeyData === undefined) continue;
    if ((yield* certificateBody(key.publicKeyData)) === wanted) {
      return yield* attrsOf(key, serviceAccount);
    }
  }
  return undefined;
});

export const ServiceAccountPublicKeyProvider = () =>
  Provider.succeed(ServiceAccountPublicKey, {
    stables: ["name", "serviceAccount", "keyId", "validAfterTime", "validBeforeTime"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined) return undefined;
      // A key is never updated in place, so an account or certificate that
      // is still unresolved, and may differ once it resolves, replaces it.
      if (!isResolved(news)) return { action: "replace" } as const;
      if (news.serviceAccount !== olds.serviceAccount) return { action: "replace" } as const;
      if (
        (yield* certificateBody(news.publicKeyData)) !==
        (yield* certificateBody(olds.publicKeyData))
      ) {
        return { action: "replace" } as const;
      }
      // The same certificate re-encoded or re-wrapped: the key Google holds
      // is already the desired one, and there is nothing to update.
      return { action: "noop" } as const;
    }),

    // A key carries no labels, so without state it is found by its
    // certificate, and may not be ours.
    read: Effect.fn(function* ({ olds, output, previous }) {
      if (output !== undefined) {
        return (yield* getKey(output.name)) === undefined ? undefined : output;
      }
      const found = yield* findUploadedKey(olds.serviceAccount, olds.publicKeyData);
      return found === undefined ? undefined : unownedUnlessPrevious(found, previous, "name");
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Observe: keep the key while it still exists, or find one a crashed
      // deploy uploaded before its state was written.
      if (output !== undefined && (yield* getKey(output.name)) !== undefined) return output;
      const existing = yield* findUploadedKey(news.serviceAccount, news.publicKeyData);
      if (existing !== undefined) return existing;

      // Ensure. A new account is eventually consistent: uploading can 404
      // for a few seconds after the account is created.
      const key = yield* iam
        .uploadProjectsServiceAccountsKeys({
          name: `projects/-/serviceAccounts/${news.serviceAccount}`,
          publicKeyData: yield* encodePublicKeyData(news.publicKeyData),
        })
        .pipe(
          Effect.retry({
            while: (error) => error._tag === "NotFound",
            schedule: Schedule.exponential("500 millis"),
            times: 8,
          }),
        );
      return yield* attrsOf(key, news.serviceAccount);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* iam.deleteProjectsServiceAccountsKeys({ name: output.name }).pipe(
        Effect.catchTags({
          NotFound: () => Effect.void,
          // Deleting an account deletes its keys, but deleting one of them
          // afterwards is a 403, not a 404. It is gone only if its account is.
          Forbidden: (error) =>
            accountExists(output.name).pipe(
              Effect.flatMap((exists) => (exists ? Effect.fail(error) : Effect.void)),
            ),
        }),
      );
    }),
  });
