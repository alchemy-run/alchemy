/**
 * Reading a custom hostname from the custom-hostnames API into the
 * `CustomHostname` resource's attributes, and its `ssl` request body, shared
 * by the resource and the runtime custom-hostname bindings.
 *
 * @internal
 */
import * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import type { Credentials } from "../Credentials.ts";
import { requireLiveResource } from "../HttpBindingDev.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret, type SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Zone } from "../Zone/Zone.ts";
import type { Attributes, Ssl } from "./CustomHostname.ts";
import type {
  CustomHostnameTokenOptions,
  ReadCustomHostnamesClient,
} from "./ReadCustomHostnames.ts";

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
  | customHostnames.PatchCustomHostnameResponse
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
  customKey: ssl?.customKey,
  customCsrId: ssl?.customCsrId,
  settings: ssl?.settings,
});

/**
 * Compare desired SSL config against observed cloud state, considering
 * only fields the user actually set (Cloudflare echoes more fields than
 * we manage, with defaults we should not fight). Returns `true` when no
 * patch is needed.
 */

/**
 * Shared scaffolding for the zone-level custom-hostname bindings
 * (`ReadCustomHostnames`, `WriteCustomHostnames`): each grants exactly one
 * SSL and Certificates permission group, on the bound zone only.
 *
 * @internal
 */
export interface CustomHostnameAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  zoneId: Effect.Effect<string>;
}

/**
 * Resolve the token a custom-hostname binding calls the API with: the Secrets
 * Store secret in `options.token`, or else an account API token the deploy
 * creates for the host, granted `permissionGroup` on the zone alone.
 *
 * @internal
 */
export const makeCustomHostnameAuth = (
  permissionGroup: "SSL and Certificates Read" | "SSL and Certificates Write",
) =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (zone: Zone, options?: CustomHostnameTokenOptions) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* requireLiveResource(zone);
      const zoneId = yield* zone.zoneId;
      if (options?.token) {
        const value = yield* readSecret(options.token);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          zoneId,
        } satisfies CustomHostnameAuth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* token.bind`CustomHostname(${permissionGroup}, ${zone})`({
          policies: [
            {
              effect: "allow",
              permissionGroups: [permissionGroup],
              resources: zone.zoneId.pipe(
                Output.flatMap((id) => Output.interpolate`com.cloudflare.api.account.zone.${id}`),
                Output.map((resource) => ({ [resource]: "*" })),
              ),
            },
          ],
        });
      }
      return {
        authorize: authorizeWith({ value: yield* token.value }),
        zoneId,
      } satisfies CustomHostnameAuth;
    });
  });

/** @internal */
export const makeReadCustomHostnamesClient = ({
  authorize,
  zoneId,
}: CustomHostnameAuth): ReadCustomHostnamesClient => ({
  getCustomHostname: (customHostnameId) =>
    authorize(
      Effect.gen(function* () {
        const id = yield* zoneId;
        const found = yield* customHostnames.getCustomHostname({ zoneId: id, customHostnameId });
        return toAttributes(narrowHostname(found), id);
      }).pipe(Effect.catchTag("CustomHostnameNotFound", () => Effect.succeed(undefined))),
    ),
  listCustomHostnames: (options) =>
    authorize(
      Effect.gen(function* () {
        const id = yield* zoneId;
        const all = yield* Stream.runCollect(
          customHostnames.listCustomHostnames.items({
            zoneId: id,
            // The exact filter matches in any case, and sees a hostname at once.
            hostname: options?.hostname ? { exact: options.hostname } : undefined,
          }),
        );
        return Array.from(all, (h) => toAttributes(narrowHostname(h), id));
      }),
    ),
});
