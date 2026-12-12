import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { DeleteGuardianEnrollment } from "./DeleteGuardianEnrollment.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link DeleteGuardianEnrollment} over the Management API (`DELETE /guardian/enrollments/{id}`), with
 * the host's own Machine to Machine application.
 */
export const DeleteGuardianEnrollmentHttp = Layer.effect(
  DeleteGuardianEnrollment,
  makeOperationHttpBinding({
    tag: "Auth0.DeleteGuardianEnrollment",
    operation: auth0.deleteEnrollmentsById,
    scopes: ["delete:guardian_enrollments"],
  }),
);
