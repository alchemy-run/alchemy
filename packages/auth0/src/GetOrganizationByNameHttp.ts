import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { GetOrganizationByName } from "./GetOrganizationByName.ts";
import { makeTenantHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetOrganizationByName} over the Management API
 * (`GET /organizations/name/{name}`), with the host's own Machine to Machine
 * application.
 */
export const GetOrganizationByNameHttp = Layer.effect(
  GetOrganizationByName,
  Effect.gen(function* () {
    const bind = yield* makeTenantHttpBinding({
      tag: "Auth0.GetOrganizationByName",
      operation: auth0.getNameByName,
      scopes: ["read:organizations"],
    });
    return Effect.fn(function* () {
      const getNameByName = yield* bind();
      return (name: string) => getNameByName({ name });
    });
  }),
);
