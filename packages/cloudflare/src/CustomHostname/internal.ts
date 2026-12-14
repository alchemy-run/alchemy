/**
 * Reading a custom hostname from the custom-hostnames API into the
 * `CustomHostname` resource's attributes, and its `ssl` request body, shared
 * by the resource and the `SSL and Certificates` bindings.
 *
 * @internal
 */
import * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Redacted from "effect/Redacted";
import type { Attributes, Ssl } from "./CustomHostname.ts";

export interface ObservedSsl {
  readonly status?: string;
  readonly method?: string;
  readonly type?: string;
  readonly wildcard?: boolean;
  readonly bundleMethod?: string;
  readonly certificateAuthority?: string;
  readonly settings?: {
    readonly ciphers?: ReadonlyArray<string>;
    readonly earlyHints?: string;
    readonly http2?: string;
    readonly minTlsVersion?: string;
    readonly tls_1_3?: string;
  };
  readonly validationRecords?: ReadonlyArray<{
    readonly cname?: string;
    readonly cnameTarget?: string;
    readonly emails?: string[];
    readonly httpBody?: string;
    readonly httpUrl?: string;
    readonly status?: string;
    readonly txtName?: string;
    readonly txtValue?: string;
  }>;
}

export interface ObservedHostname {
  readonly id: string;
  readonly hostname: string;
  readonly status?: string;
  readonly customMetadata?: Record<string, unknown>;
  readonly customOriginServer?: string;
  readonly customOriginSni?: string;
  readonly ownershipVerification?: {
    readonly name?: string;
    readonly type?: string;
    readonly value?: string;
  };
  readonly ownershipVerificationHttp?: {
    readonly httpBody?: string;
    readonly httpUrl?: string;
  };
  readonly ssl?: ObservedSsl;
}

const undef = <T>(v: T | null | undefined): T | undefined => (v == null ? undefined : v);

export type RawHostname =
  | customHostnames.GetCustomHostnameResponse
  | customHostnames.CreateCustomHostnameResponse
  | customHostnames.EditCustomHostnameResponse
  | customHostnames.ListCustomHostnamesResponse["result"][number];

export const narrowHostname = (raw: RawHostname): ObservedHostname => ({
  id: raw.id,
  hostname: raw.hostname,
  status: undef(raw.status),
  customMetadata: undef(raw.customMetadata),
  customOriginServer: undef(raw.customOriginServer),
  customOriginSni: undef(raw.customOriginSni),
  ownershipVerification:
    raw.ownershipVerification == null
      ? undefined
      : {
          name: undef(raw.ownershipVerification.name),
          type: undef(raw.ownershipVerification.type),
          value: undef(raw.ownershipVerification.value),
        },
  ownershipVerificationHttp:
    raw.ownershipVerificationHttp == null
      ? undefined
      : {
          httpBody: undef(raw.ownershipVerificationHttp.httpBody),
          httpUrl: undef(raw.ownershipVerificationHttp.httpUrl),
        },
  ssl:
    raw.ssl == null
      ? undefined
      : {
          status: undef(raw.ssl.status),
          method: undef(raw.ssl.method),
          type: undef(raw.ssl.type),
          wildcard: undef(raw.ssl.wildcard),
          bundleMethod: undef(raw.ssl.bundleMethod),
          certificateAuthority: undef(raw.ssl.certificateAuthority),
          settings:
            raw.ssl.settings == null
              ? undefined
              : {
                  ciphers: undef(raw.ssl.settings.ciphers),
                  earlyHints: undef(raw.ssl.settings.earlyHints),
                  http2: undef(raw.ssl.settings.http2),
                  minTlsVersion: undef(raw.ssl.settings.minTlsVersion),
                  tls_1_3: undef(raw.ssl.settings.tls_1_3),
                },
          validationRecords:
            raw.ssl.validationRecords == null
              ? undefined
              : raw.ssl.validationRecords.map((r) => ({
                  cname: undef(r.cname),
                  cnameTarget: undef(r.cnameTarget),
                  emails: undef(r.emails),
                  httpBody: undef(r.httpBody),
                  httpUrl: undef(r.httpUrl),
                  status: undef(r.status),
                  txtName: undef(r.txtName),
                  txtValue: undef(r.txtValue),
                })),
        },
});

export const toAttributes = (observed: ObservedHostname, zoneId: string): Attributes => ({
  customHostnameId: observed.id,
  zoneId,
  hostname: observed.hostname,
  status: observed.status,
  sslStatus: observed.ssl?.status,
  ownershipVerification:
    observed.ownershipVerification === undefined
      ? undefined
      : {
          name: observed.ownershipVerification.name,
          type: observed.ownershipVerification.type,
          value: observed.ownershipVerification.value,
        },
  ownershipVerificationHttp:
    observed.ownershipVerificationHttp === undefined
      ? undefined
      : {
          httpUrl: observed.ownershipVerificationHttp.httpUrl,
          httpBody: observed.ownershipVerificationHttp.httpBody,
        },
  validationRecords:
    observed.ssl?.validationRecords === undefined
      ? undefined
      : observed.ssl.validationRecords.map((r) => ({
          cname: r.cname,
          cnameTarget: r.cnameTarget,
          emails: r.emails,
          httpBody: r.httpBody,
          httpUrl: r.httpUrl,
          status: r.status,
          txtName: r.txtName,
          txtValue: r.txtValue,
        })),
});

/** The create and patch `ssl` body, with the resource's defaults: `txt` validation, `dv`. */
export const buildSslBody = (ssl: Ssl | undefined) => ({
  method: ssl?.method ?? "txt",
  type: ssl?.type ?? ("dv" as const),
  certificateAuthority: ssl?.certificateAuthority,
  bundleMethod: ssl?.bundleMethod,
  cloudflareBranding: ssl?.cloudflareBranding,
  wildcard: ssl?.wildcard,
  customCertificate: ssl?.customCertificate,
  customKey: ssl?.customKey === undefined ? undefined : Redacted.make(ssl.customKey),
  customCsrId: ssl?.customCsrId,
  settings: ssl?.settings,
});
