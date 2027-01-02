import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreatePasswordChangeTicket } from "./CreatePasswordChangeTicket.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link CreatePasswordChangeTicket} over the Management API (`POST /tickets/password-change`), with
 * the host's own Machine to Machine application.
 */
export const CreatePasswordChangeTicketHttp = Layer.effect(
  CreatePasswordChangeTicket,
  makeOperationHttpBinding({
    tag: "Auth0.CreatePasswordChangeTicket",
    operation: auth0.postPasswordChange,
    scopes: ["create:user_tickets"],
  }),
);
