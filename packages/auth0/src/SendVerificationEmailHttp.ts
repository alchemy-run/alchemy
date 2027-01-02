import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import type { Client } from "./Client.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { SendVerificationEmail } from "./SendVerificationEmail.ts";

/**
 * {@link SendVerificationEmail} over the Management API (`POST /jobs/verification-email`), with
 * the host's own Machine to Machine application.
 */
export const SendVerificationEmailHttp = Layer.effect(
  SendVerificationEmail,
  makeOperationHttpBinding({
    tag: "Auth0.SendVerificationEmail",
    operation: auth0.postVerificationEmail,
    scopes: ["update:users"],
    inject: [{ field: "client_id", value: (client: Client) => client.clientId }],
  }),
);
