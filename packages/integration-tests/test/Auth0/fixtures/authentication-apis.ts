import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";

/**
 * Shared by the two Authentication API binding Actions
 * (`authentication-action.ts`, `authentication-public-action.ts`), kept out
 * of either Action's module so neither bundles the other.
 */

/** The API tokens are requested for and verified against. */
export const AuthnTokensApi = Auth0.ResourceServer("AuthnTokensApi", {
  scopes: [{ value: "read:things" }, { value: "write:things" }],
});

/** A second API: its tokens are refused by the first API's verifier (`audience`). */
export const AuthnOtherApi = Auth0.ResourceServer("AuthnOtherApi", {
  scopes: [{ value: "read:other" }],
});

/** How a call ended: `"ok"`, an `AccessTokenInvalid`'s reason, or another error's tag. */
export const verdict = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.as("ok"),
    Effect.catch((error) =>
      Effect.succeed("reason" in error ? String(error.reason) : String(error._tag)),
    ),
  );
