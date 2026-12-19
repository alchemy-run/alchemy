import * as core from "@distilled.cloud/bunny/core";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { bytesToBase64 } from "alchemy/Util/base64";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";
import { withPullZoneLock } from "./internal.ts";

/**
 * bunny.net says the hostname is already registered, and it is not on this
 * pull zone: another pull zone of the account has it.
 */
export class HostnameRegisteredElsewhere extends Data.TaggedError("HostnameRegisteredElsewhere")<{
  readonly hostname: string;
  readonly pullZoneId: number;
}> {
  override get message() {
    return `Hostname "${this.hostname}" is registered on another pull zone, so it can't be added to pull zone ${this.pullZoneId}.`;
  }
}

/** Key algorithm of the certificates bunny.net issues for a hostname. */
export type HostnamePrivateKeyType = "ecdsa" | "rsa";

/** A certificate you supply for a hostname. */
export interface HostnameCustomCertificate {
  /** The certificate chain, PEM encoded. */
  certificate: string;
  /** The certificate's private key, PEM encoded. */
  privateKey: Redacted.Redacted<string>;
}

export interface HostnameProps {
  /**
   * Id of the pull zone the hostname is added to.
   *
   * Changing it replaces the hostname.
   */
  pullZoneId: number;
  /**
   * The hostname, e.g. `cdn.example.com`. Its DNS must point at the pull
   * zone (a CNAME to `cnameTarget`) before traffic or a free certificate
   * works; bunny.net accepts the hostname before that.
   *
   * Changing it replaces the hostname.
   */
  hostname: string;
  /**
   * The hostname's TLS certificate: `"free"` has bunny.net issue and renew
   * one (the hostname's DNS must point at the pull zone; the request is
   * retried for about 70 seconds while a new record starts resolving), or
   * supply your own. Omit for no certificate.
   */
  certificate?: "free" | HostnameCustomCertificate;
  /**
   * Redirect HTTP requests to HTTPS. Needs a `certificate`.
   * @default false
   */
  forceSsl?: boolean;
  /**
   * Key algorithm of the certificates bunny.net issues for the hostname.
   * @default "ecdsa"
   */
  privateKeyType?: HostnamePrivateKeyType;
}

export interface HostnameAttributes {
  /** Id of the pull zone the hostname is on. */
  pullZoneId: number;
  /** The hostname, lowercase. */
  hostname: string;
  /** Numeric id of the hostname. */
  hostnameId: number;
  /** The pull zone's bunny.net hostname, the target of this hostname's CNAME record. */
  cnameTarget: string;
  /** Whether HTTP requests are redirected to HTTPS. */
  forceSsl: boolean;
  /** Whether the hostname has a certificate. */
  hasCertificate: boolean;
  /** Key algorithm of the certificates bunny.net issues for the hostname. */
  privateKeyType: HostnamePrivateKeyType;
}

export type Hostname = Resource<
  "Bunny.CDN.Hostname",
  HostnameProps,
  HostnameAttributes,
  never,
  Providers
>;

/**
 * A custom hostname on a bunny.net pull zone, with its TLS certificate.
 *
 * A hostname belongs to its pull zone: it is identified by the pull zone id
 * and the hostname, and is removed with the zone.
 *
 * :::caution
 * Changing `pullZoneId` or `hostname` replaces the hostname. The old
 * hostname stops serving when it is removed from its pull zone, and the new
 * one needs its own DNS record and certificate.
 * :::
 * @see https://docs.bunny.net/docs/cdn-custom-hostname
 *
 * ### Adding a hostname
 * **Example:** Hostname with a free certificate
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * // cdn.example.com must already be a CNAME to cdn.hostname
 * const hostname = yield* Bunny.CDN.Hostname("SiteHostname", {
 *   pullZoneId: cdn.pullZoneId,
 *   hostname: "cdn.example.com",
 *   certificate: "free",
 *   forceSsl: true,
 * });
 * ```
 *
 * **Example:** Hostname without a certificate
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const hostname = yield* Bunny.CDN.Hostname("SiteHostname", {
 *   pullZoneId: cdn.pullZoneId,
 *   hostname: "cdn.example.com",
 * });
 * // point the DNS record at hostname.cnameTarget
 * ```
 *
 * ### Bringing your own certificate
 * **Example:** Certificate and key from configuration
 * ```typescript
 * const certificate = yield* Config.string("CDN_CERTIFICATE");
 * const privateKey = yield* Config.Redacted("CDN_PRIVATE_KEY");
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const hostname = yield* Bunny.CDN.Hostname("SiteHostname", {
 *   pullZoneId: cdn.pullZoneId,
 *   hostname: "cdn.example.com",
 *   certificate: { certificate, privateKey },
 *   forceSsl: true,
 * });
 * ```
 *
 * @resource
 * @product CDN
 */
export const Hostname = Resource<Hostname>("Bunny.CDN.Hostname");

// bunny.net's `CertificateProvisionType` of a certificate the user uploaded.
const PROVISION_CUSTOM = 3;

/** bunny.net takes and returns certificate files as base64 of the PEM text. */
const encodePem = (pem: string) => bytesToBase64(new TextEncoder().encode(pem));

const keyTypeOf = (type: core.HostnameModel["CertificateKeyType"]): HostnamePrivateKeyType =>
  type === 1 ? "rsa" : "ecdsa";

export const HostnameProvider = () =>
  Provider.effect(
    Hostname,
    Effect.gen(function* () {
      const getZone = yield* core.getPullZone;
      const addHostname = yield* core.addPullZoneHostname;
      const removeHostname = yield* core.removePullZoneHostname;
      const setForceSsl = yield* core.setPullZoneForceSSL;
      const loadFreeCertificate = yield* core.loadFreeCertificate;
      const addCertificate = yield* core.addPullZoneCertificate;
      const removeCertificate = yield* core.removePullZoneCertificate;
      const updateKeyType = yield* core.updatePullZonePrivateKeyType;

      /** The hostname as its pull zone lists it, with the uploaded certificate. */
      const observe = Effect.fn(function* (pullZoneId: number, hostname: string) {
        const zone = yield* getZone({ id: pullZoneId, includeCertificate: true }).pipe(
          Effect.catchTag("PullZoneNotFound", () => Effect.undefined),
        );
        const host = zone?.Hostnames?.find((entry) => entry.Value?.toLowerCase() === hostname);
        if (!zone || host?.Id === undefined) return undefined;
        const system = zone.Hostnames?.find((entry) => entry.IsSystemHostname)?.Value;
        return {
          host,
          attrs: {
            pullZoneId,
            hostname,
            hostnameId: host.Id,
            cnameTarget: system ?? `${zone.Name}.${zone.CnameDomain ?? "b-cdn.net"}`,
            forceSsl: host.ForceSSL ?? false,
            hasCertificate: host.HasCertificate ?? false,
            privateKeyType: keyTypeOf(host.CertificateKeyType),
          } satisfies HostnameAttributes,
        };
      });

      return {
        stables: ["pullZoneId", "hostname", "hostnameId", "cnameTarget"],

        // Hostnames are deleted with their pull zone, which `PullZone`'s
        // list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          return news.pullZoneId !== output.pullZoneId ||
            news.hostname.toLowerCase() !== output.hostname
            ? ({ action: "replace" } as const)
            : undefined;
        }),

        // A hostname is owned through its pull zone: whoever may manage the
        // zone may manage the hostnames on it.
        read: Effect.fn(function* ({ olds, output }) {
          const pullZoneId = output?.pullZoneId ?? olds?.pullZoneId;
          const hostname = output?.hostname ?? olds?.hostname?.toLowerCase();
          if (pullZoneId === undefined || hostname === undefined) return undefined;
          const found = yield* observe(pullZoneId, hostname);
          return found?.attrs;
        }),

        reconcile: Effect.fn(
          function* ({ news }) {
            const id = news.pullZoneId;
            const hostname = news.hostname.toLowerCase();

            // Observe, then ensure. "Already registered" after a miss is a
            // race with a peer reconcile, or the hostname is on another zone.
            let found = yield* observe(id, hostname);
            if (!found) {
              yield* addHostname({ id, Hostname: hostname }).pipe(
                Effect.catchTag("PullZoneHostnameAlreadyRegistered", () => Effect.void),
              );
              found = yield* observe(id, hostname);
            }
            if (!found) return yield* new HostnameRegisteredElsewhere({ hostname, pullZoneId: id });
            const { host } = found;

            // Sync. Force SSL needs a certificate, so it is turned off before
            // the certificate changes and on after.
            const forceSsl = news.forceSsl ?? false;
            if (!forceSsl && host.ForceSSL === true) {
              yield* setForceSsl({ id, Hostname: hostname, ForceSSL: false });
            }

            // Changing the key type drops the hostname's certificate, so it
            // goes first and the certificate is put back after it.
            const keyType = news.privateKeyType ?? "ecdsa";
            const keyTypeChanged = keyTypeOf(host.CertificateKeyType) !== keyType;
            if (keyTypeChanged) {
              yield* updateKeyType({ id, Hostname: hostname, KeyType: keyType === "rsa" ? 1 : 0 });
            }
            const hasCertificate = host.HasCertificate === true && !keyTypeChanged;

            const certificate = news.certificate;
            if (certificate === undefined) {
              if (hasCertificate) yield* removeCertificate({ id, Hostname: hostname });
            } else if (certificate === "free") {
              if (!hasCertificate || host.CertificateProvisionType === PROVISION_CUSTOM) {
                // bunny.net validates over DNS: a record published in this
                // same deploy may not resolve yet (8 s × 9, about 70 s).
                yield* loadFreeCertificate({ hostname }).pipe(
                  Effect.retry({
                    while: (error) => error._tag === "PullZoneCertificateRequestFailed",
                    schedule: Schedule.spaced("8 seconds"),
                    times: 9,
                  }),
                );
              }
            } else {
              const encoded = encodePem(certificate.certificate);
              // bunny.net keeps answering a removed certificate's text, so its
              // presence is checked too.
              if (!hasCertificate || host.Certificate !== encoded) {
                const keyPem = reveal(certificate.privateKey);
                yield* addCertificate({
                  id,
                  Hostname: hostname,
                  Certificate: encoded,
                  CertificateKey: Redacted.make(encodePem(keyPem)),
                });
              }
            }

            if (forceSsl && host.ForceSSL !== true) {
              yield* setForceSsl({ id, Hostname: hostname, ForceSSL: true });
            }

            const synced = yield* observe(id, hostname);
            if (!synced)
              return yield* new HostnameRegisteredElsewhere({ hostname, pullZoneId: id });
            return synced.attrs;
          },
          (effect, { news }) => withPullZoneLock(news.pullZoneId)(effect),
        ),

        delete: Effect.fn(
          function* ({ output }) {
            yield* removeHostname({ id: output.pullZoneId, Hostname: output.hostname }).pipe(
              Effect.catchTag(["PullZoneNotFound", "PullZoneHostnameNotFound"], () => Effect.void),
            );
          },
          (effect, { output }) => withPullZoneLock(output.pullZoneId)(effect),
        ),
      };
    }),
  );
