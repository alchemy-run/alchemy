import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import type { PermissionGroupRef } from "../ApiToken/Common.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Credentials } from "../Credentials.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret, type SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/**
 * How an account-level binding authorizes its calls to the Cloudflare API.
 * Shared by the bindings that each grant exactly one permission group on the
 * account (`KV.WriteStorage`, `Queues.WriteQueues`, …).
 *
 * NOT exported from `index.ts`.
 */
export interface AccountAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  accountId: Effect.Effect<string>;
}

/**
 * Resolve the token an account-level binding calls the API with: the Secrets
 * Store secret in `options.token`, or else an account API token the deploy
 * creates for the host, granted `permissionGroup` on the account and nothing
 * more. `label` names the grant on the token (`KV`, `Queues`, …).
 *
 * Pass several groups only where Cloudflare's API refuses the binding's own
 * group alone (measured, as Pipelines needs its R2 Storage counterpart).
 *
 * Requires `ReadSecret`: provide `ReadSecretBinding` on the binding's layer.
 */
const isGroupList = (
  group: PermissionGroupRef | readonly PermissionGroupRef[],
): group is readonly PermissionGroupRef[] => Array.isArray(group);

export const makeAccountAuth = (
  label: string,
  permissionGroup: PermissionGroupRef | readonly [PermissionGroupRef, ...PermissionGroupRef[]],
) =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (options?: { token?: Secret }) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        } satisfies AccountAuth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // Account-level groups: the account is the only scope.
        const permissionGroups: PermissionGroupRef[] = isGroupList(permissionGroup)
          ? [...permissionGroup]
          : [permissionGroup];
        yield* token.bind`${label}(${permissionGroups.map((group) => (typeof group === "string" ? group : group.id)).join(", ")})`(
          {
            policies: [
              {
                effect: "allow",
                permissionGroups,
                resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
              },
            ],
          },
        );
      }
      return {
        authorize: authorizeWith({ value: yield* token.value }),
        accountId: yield* token.accountId,
      } satisfies AccountAuth;
    });
  });
