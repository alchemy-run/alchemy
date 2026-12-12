import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreateEmailVerificationTicket } from "./CreateEmailVerificationTicket.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link CreateEmailVerificationTicket} over the Management API (`POST /tickets/email-verification`), with
 * the host's own Machine to Machine application.
 */
export const CreateEmailVerificationTicketHttp = Layer.effect(
  CreateEmailVerificationTicket,
  makeOperationHttpBinding({
    tag: "Auth0.CreateEmailVerificationTicket",
    operation: auth0.postEmailVerification,
    scopes: ["create:user_tickets"],
  }),
);
