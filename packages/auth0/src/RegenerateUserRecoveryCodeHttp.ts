import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RegenerateUserRecoveryCode } from "./RegenerateUserRecoveryCode.ts";

/**
 * {@link RegenerateUserRecoveryCode} over the Management API (`POST /users/{id}/recovery-code-regeneration`), with
 * the host's own Machine to Machine application.
 */
export const RegenerateUserRecoveryCodeHttp = Layer.effect(
  RegenerateUserRecoveryCode,
  makeOperationHttpBinding({
    tag: "Auth0.RegenerateUserRecoveryCode",
    operation: auth0.postRecoveryCodeRegeneration,
    scopes: ["update:users"],
  }),
);
