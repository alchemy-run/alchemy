import * as blob from "@distilled.cloud/azure/storage-blob";
import * as Output from "alchemy/Output";
import * as Clock from "effect/Clock";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Layer from "effect/Layer";
import * as AzureBindings from "../../AzureBindings.ts";
import type { BlobContainer } from "../BlobContainer.ts";
import { BlobRoles, GrantOnScope, type BlobRole } from "../BlobContainerHttp.ts";
import { PresignBlobFailed, type PresignedBlobRequest } from "../PresignDownloadBlob.ts";

/**
 * Shared scaffolding for the blob SAS bindings (`PresignDownloadBlob`,
 * `PresignUploadBlockBlob`): a user delegation SAS, signed with a key the host's own
 * Entra identity requests from the Blob service. No account key is read or
 * stored.
 *
 * NOT exported from `index.ts`.
 */

/** The SAS format version; it fixes the string-to-sign below. */
const SAS_VERSION = "2022-11-02";
const DEFAULT_EXPIRES_IN = 900;
/** A user delegation key, and so its SAS, lives at most seven days. */
const MAX_EXPIRES_IN = 604_800;
/** Tolerates clock skew between this host and Azure Storage. */
const CLOCK_SKEW_MILLIS = 5 * 60_000;

/** `2026-01-02T03:04:05Z`: SAS times carry no milliseconds. */
const isoSeconds = (millis: number) => `${new Date(millis).toISOString().slice(0, 19)}Z`;

/** RFC 3986 percent-encoding of each path segment. */
const encodePath = (name: string) =>
  name
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");

/** HMAC over Web Crypto. `SecureRandom` backs key generation, which this never does. */
const MacLive = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

/** What one SAS grants, besides the blob. */
export interface BlobSasParts {
  readonly blob: string;
  readonly expiresIn: number | undefined;
  /** `r` (read), `c` (create only), `w` (write), in Azure's canonical order. */
  readonly permissions: string;
  /** Response header overrides, signed into the URL (GET only). */
  readonly contentType?: string | undefined;
  readonly contentDisposition?: string | undefined;
}

export const makeBlobSasBinding = <I>(options: {
  /** Fully-qualified binding tag, e.g. `Azure.Storage.PresignDownloadBlob`. */
  readonly tag: string;
  readonly method: "GET" | "PUT";
  /** Role on the container: a SAS grants at most what its signer may do. */
  readonly role: BlobRole;
  readonly parts: (input: I) => BlobSasParts;
  /** Headers the client must send, e.g. `x-ms-blob-type`. */
  readonly headers: Record<string, string>;
}) =>
  Effect.gen(function* () {
    const grant = yield* GrantOnScope;
    const getKey = yield* AzureBindings.withCredentials(blob.GetServiceUserDelegationKey);
    // One key per account, reused until a SAS would outlive it.
    const keys = new Map<string, blob.GetServiceUserDelegationKeyResponse>();

    const delegationKey = Effect.fn(function* (accountUrl: string, until: number, now: number) {
      const cached = keys.get(accountUrl);
      if (cached !== undefined && Date.parse(cached.SignedExpiry) >= until) return cached;
      const key = yield* getKey({
        url: accountUrl,
        Start: isoSeconds(now - CLOCK_SKEW_MILLIS),
        Expiry: isoSeconds(
          Math.min(Math.max(until, now + 86_400_000), now + MAX_EXPIRES_IN * 1000),
        ),
      });
      keys.set(accountUrl, key);
      return key;
    });

    return Effect.fn(function* (container: BlobContainer) {
      // The key is requested of the account; the SAS reaches only the
      // container's blobs, and only what `role` allows there.
      yield* grant(options.tag, container, container.containerId, options.role);
      yield* grant(
        `${options.tag}.Delegate`,
        container,
        container.containerId.pipe(Output.map((id) => id.slice(0, id.indexOf("/blobServices/")))),
        BlobRoles.Delegator,
      );
      const account = yield* container.storageAccount;
      const containerName = yield* container.containerName;
      return Effect.fn(`${options.tag}(${container.LogicalId})`)(function* (input: I) {
        const parts = options.parts(input);
        const accountName = yield* account;
        const name = yield* containerName;
        const accountUrl = `https://${accountName}.blob.core.windows.net`;
        const now = yield* Clock.currentTimeMillis;
        const expiresIn = Math.min(
          Math.max(Math.floor(parts.expiresIn ?? DEFAULT_EXPIRES_IN), 1),
          MAX_EXPIRES_IN,
        );
        const expiry = now + expiresIn * 1000;
        const key = yield* delegationKey(accountUrl, expiry, now);
        const start = isoSeconds(now - CLOCK_SKEW_MILLIS);
        const end = isoSeconds(expiry);
        // https://learn.microsoft.com/rest/api/storageservices/create-user-delegation-sas#version-2020-12-06-and-later
        const stringToSign = [
          parts.permissions,
          start,
          end,
          `/blob/${accountName}/${name}/${parts.blob}`,
          key.SignedOid,
          key.SignedTid,
          key.SignedStart,
          key.SignedExpiry,
          key.SignedService,
          key.SignedVersion,
          "", // signedAuthorizedUserObjectId
          "", // signedUnauthorizedUserObjectId
          "", // signedCorrelationId
          "", // signedIP
          "https",
          SAS_VERSION,
          "b",
          "", // signedSnapshotTime
          "", // signedEncryptionScope
          "", // rscc
          parts.contentDisposition ?? "",
          "", // rsce
          "", // rscl
          parts.contentType ?? "",
        ].join("\n");
        const secret = yield* Effect.fromResult(Base64.decode(key.Value)).pipe(
          Effect.mapError(
            (cause) =>
              new PresignBlobFailed({ message: "The user delegation key is not base64", cause }),
          ),
        );
        const signature = yield* Effect.gen(function* () {
          const mac = yield* Mac.Mac;
          return yield* mac.sign(
            yield* Mac.key(Mac.hmacSha256, secret),
            new TextEncoder().encode(stringToSign),
          );
        }).pipe(
          Effect.provide(MacLive),
          Effect.mapError(
            (cause) => new PresignBlobFailed({ message: "HMAC-SHA256 signing failed", cause }),
          ),
        );
        const query = new URLSearchParams({
          sp: parts.permissions,
          st: start,
          se: end,
          skoid: key.SignedOid,
          sktid: key.SignedTid,
          skt: key.SignedStart,
          ske: key.SignedExpiry,
          sks: key.SignedService,
          skv: key.SignedVersion,
          spr: "https",
          sv: SAS_VERSION,
          sr: "b",
        });
        if (parts.contentDisposition !== undefined) query.set("rscd", parts.contentDisposition);
        if (parts.contentType !== undefined) query.set("rsct", parts.contentType);
        query.set("sig", Base64.encode(signature));
        return {
          method: options.method,
          url: `${accountUrl}/${name}/${encodePath(parts.blob)}?${query}`,
          headers: { ...options.headers },
        } satisfies PresignedBlobRequest;
      });
    });
  });
