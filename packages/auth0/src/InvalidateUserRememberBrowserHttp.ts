import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { InvalidateUserRememberBrowser } from "./InvalidateUserRememberBrowser.ts";

/**
 * {@link InvalidateUserRememberBrowser} over the Management API (`POST /users/{id}/multifactor/actions/invalidate-remember-browser`), with
 * the host's own Machine to Machine application.
 */
export const InvalidateUserRememberBrowserHttp = Layer.effect(
  InvalidateUserRememberBrowser,
  makeOperationHttpBinding({
    tag: "Auth0.InvalidateUserRememberBrowser",
    operation: auth0.postInvalidateRememberBrowser,
    scopes: ["update:users"],
  }),
);
