import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreateGuardianEnrollmentTicket } from "./CreateGuardianEnrollmentTicket.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link CreateGuardianEnrollmentTicket} over the Management API (`POST /guardian/enrollments/ticket`), with
 * the host's own Machine to Machine application.
 */
export const CreateGuardianEnrollmentTicketHttp = Layer.effect(
  CreateGuardianEnrollmentTicket,
  makeOperationHttpBinding({
    tag: "Auth0.CreateGuardianEnrollmentTicket",
    operation: auth0.postTicket,
    scopes: ["create:guardian_enrollment_tickets"],
  }),
);
