/**
 * Shared scaffolding for the zone-level `SSL and Certificates` bindings
 * (`ReadSslAndCertificates`, `WriteSslAndCertificates`): each grants exactly
 * one of the two permission groups, on the bound zone only.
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
import { narrowHostname, toAttributes } from "../CustomHostname/internal.ts";
import { requireLiveResource } from "../HttpBindingDev.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret, type SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Zone } from "../Zone/Zone.ts";
import type {
  ReadSslAndCertificatesClient,
  SslAndCertificatesTokenOptions,
} from "./ReadSslAndCertificates.ts";

/** @internal */
export interface SslAndCertificatesAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  zoneId: Effect.Effect<string>;
}

/**
 * Resolve the token an `SSL and Certificates` binding calls the API with: the Secrets
 * Store secret in `options.token`, or else an account API token the deploy
 * creates for the host, granted `permissionGroup` on the zone alone.
 *
 * @internal
 */
export const makeSslAndCertificatesAuth = (
  permissionGroup: "SSL and Certificates Read" | "SSL and Certificates Write",
) =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (zone: Zone, options?: SslAndCertificatesTokenOptions) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* requireLiveResource(zone);
      const zoneId = yield* zone.zoneId;
      if (options?.token) {
        const value = yield* readSecret(options.token);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          zoneId,
        } satisfies SslAndCertificatesAuth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* token.bind`SslAndCertificates(${permissionGroup}, ${zone})`({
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
      } satisfies SslAndCertificatesAuth;
    });
  });

/** @internal */
export const makeReadSslAndCertificatesClient = ({
  authorize,
  zoneId,
}: SslAndCertificatesAuth): ReadSslAndCertificatesClient => ({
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
