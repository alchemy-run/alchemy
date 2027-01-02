import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetRole } from "./GetRole.ts";
import { makeByIdHttpBinding } from "./internal/BindingHttp.ts";
import type { Role } from "./Role.ts";

/**
 * {@link GetRole} over the Management API (`GET /roles/{id}`), with the
 * host's own Machine to Machine application.
 */
export const GetRoleHttp = Layer.effect(
  GetRole,
  makeByIdHttpBinding({
    tag: "Auth0.GetRole",
    operation: auth0.getRole,
    scopes: ["read:roles"],
    id: (role: Role) => role.roleId,
  }),
);
