import type { Checked } from "@distilled.cloud/core/config";
import {
  check,
  type Config,
  Credentials,
  DEFAULT_API_BASE_URL,
  makeJwtCredentials,
} from "@distilled.cloud/daytona/v2/Credentials";
import type { TokenRequestFailed } from "@distilled.cloud/daytona/v2/Errors";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import { sha256 } from "alchemy/Util/sha256";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import {
  DAYTONA_V2_AUTH_PROVIDER_NAME,
  type DaytonaV2ResolvedCredentials,
} from "./AuthProvider.ts";

export {
  check,
  credentials,
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
  DEFAULT_TOOLBOX_BASE_URL,
  fromApiKey,
  fromJwt,
  withSandbox,
} from "@distilled.cloud/daytona/v2/Credentials";
export { withSandboxToken } from "@distilled.cloud/daytona/v2/Toolbox";

/** Resolved Daytona v2 authentication metadata and credential channels. */
export interface ResolvedAuthContext {
  readonly kind: "apiKey" | "jwt";
  /** True when the configured API key is an organization API key (`dtno_...`). */
  readonly isOrgKey?: boolean;
  readonly projectId?: string;
  readonly orgId?: string;
  /** Data-plane credentials: project/organization API key or exchanged `platform_token`. */
  readonly dataPlaneCredentials: Effect.Effect<Checked<Config>, TokenRequestFailed>;
  /** Raw `user_jwt` credentials for `user_jwt`-only control-plane endpoints. */
  readonly userJwtCredentials?: Effect.Effect<Checked<Config>, TokenRequestFailed>;
}

/**
 * Optional auth context provided by {@link fromAuthProvider} alongside
 * {@link Credentials} so control-plane providers can send raw `user_jwt`
 * credentials and resolve `projectId` / `orgId` without hitting
 * `GET /api-keys/current`.
 */
export class AuthContext extends Context.Service<AuthContext, Effect.Effect<ResolvedAuthContext>>()(
  "DaytonaV2AuthContext",
) {}

/**
 * Build a `Credentials` layer from a pre-validated runtime config (minted
 * `ProjectApiKey` or `OrgApiKey` attributes stored in `RuntimeContext`).
 */
export const fromRuntimeConfig = (config: Config) =>
  Layer.effect(
    Credentials,
    check(config).pipe(Effect.map((checked) => Effect.succeed(checked))),
  ).pipe(Layer.orDie);

/**
 * A `Credentials` + `AuthContext` layer that resolves Daytona v2 credentials
 * through the Alchemy AuthProvider for the current profile.
 */
export const fromAuthProvider = () => {
  const authContextLayer = Layer.effect(
    AuthContext,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const resolve = yield* lazyCredentials<DaytonaV2ResolvedCredentials>()(
        DAYTONA_V2_AUTH_PROVIDER_NAME,
        (creds) => creds,
      );
      const jwtLock = Semaphore.makeUnsafe(1);
      let cachedJwtKey: string | undefined;
      let cachedJwt: Effect.Effect<Checked<Config>, TokenRequestFailed> | undefined;

      const orDieUnavailable = orDieCredentialsUnavailable(DAYTONA_V2_AUTH_PROVIDER_NAME);

      return Effect.gen(function* () {
        const creds = yield* resolve.pipe(orDieUnavailable);
        const apiBaseUrl = creds.apiBaseUrl || DEFAULT_API_BASE_URL;
        const toolboxBaseUrl = creds.toolboxBaseUrl ?? `${apiBaseUrl.replace(/\/+$/, "")}/toolbox`;
        if (creds.type === "apiKey") {
          const checked = yield* check({
            token: creds.apiKey,
            apiBaseUrl,
            toolboxBaseUrl,
            ...(creds.region !== undefined ? { region: creds.region } : {}),
          }).pipe(orDieUnavailable);
          return {
            kind: "apiKey" as const,
            isOrgKey: Redacted.value(creds.apiKey).startsWith("dtno_"),
            orgId: creds.orgId,
            dataPlaneCredentials: Effect.succeed(checked),
          } satisfies ResolvedAuthContext;
        }
        const rawJwt = Redacted.value(creds.jwtToken);
        const tokenHash = yield* sha256(rawJwt);
        const key = `${tokenHash}\0${apiBaseUrl}\0${toolboxBaseUrl}\0${creds.projectId}\0${creds.orgId ?? ""}\0${creds.region ?? ""}`;
        const dataPlaneCredentials = yield* jwtLock.withPermits(1)(
          Effect.gen(function* () {
            if (cachedJwt === undefined || cachedJwtKey !== key) {
              cachedJwt = yield* makeJwtCredentials({
                jwtToken: creds.jwtToken,
                projectId: creds.projectId,
                apiBaseUrl,
                toolboxBaseUrl,
                region: creds.region,
              }).pipe(Effect.provideService(HttpClient.HttpClient, client), orDieUnavailable);
              cachedJwtKey = key;
            }
            return cachedJwt;
          }),
        );
        const checkedUserJwt = yield* check({
          token: creds.jwtToken,
          apiBaseUrl,
          toolboxBaseUrl,
          ...(creds.region !== undefined ? { region: creds.region } : {}),
        }).pipe(orDieUnavailable);
        return {
          kind: "jwt" as const,
          projectId: creds.projectId,
          orgId: creds.orgId,
          dataPlaneCredentials,
          userJwtCredentials: Effect.succeed(checkedUserJwt),
        } satisfies ResolvedAuthContext;
      });
    }),
  );

  const credentialsLayer = Layer.effect(
    Credentials,
    Effect.map(AuthContext, (resolveAuth) =>
      Effect.flatMap(resolveAuth, (ctx) => ctx.dataPlaneCredentials),
    ),
  );

  return credentialsLayer.pipe(Layer.provideMerge(authContextLayer));
};
