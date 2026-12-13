import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv, getEnvRedacted } from "alchemy/Auth/Env";
import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
} from "alchemy/Auth/StoredAuthProvider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export const DEPOT_AUTH_PROVIDER_NAME = "Depot";

export interface DepotResolvedCredentials {
  readonly token: Redacted.Redacted<string>;
  readonly organizationId?: string;
}

const depotAuth = makeStoredAuthProvider<DepotResolvedCredentials>({
  provider: DEPOT_AUTH_PROVIDER_NAME,
  fields: [
    { name: "token", label: "Depot organization token", secret: true },
    { name: "organizationId", label: "Depot organization ID", optional: true },
  ],
  toResolved: (values) => ({
    token: storedSecret(values.token) ?? Redacted.make(""),
    organizationId: storedValueText(values.organizationId),
  }),
  readEnvironment: Effect.gen(function* () {
    const token = yield* getEnvRedacted("DEPOT_TOKEN");
    if (!token || !Redacted.value(token)) {
      return yield* AuthError.make({
        message: "Set DEPOT_TOKEN or configure Depot in your Alchemy profile.",
      });
    }
    const organizationId = yield* getEnv("DEPOT_ORG_ID");
    return { token, organizationId };
  }),
  environment: [
    {
      name: "DEPOT_TOKEN",
      secret: true,
      required: true,
      description: "Depot organization API token.",
    },
    {
      name: "DEPOT_ORG_ID",
      required: false,
      description: "Depot organization ID for APIs that require it.",
    },
  ],
});

export const DepotAuth = depotAuth.layer;
