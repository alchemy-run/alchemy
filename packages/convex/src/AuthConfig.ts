/**
 * A value that the deployment reads from its own environment variable. In a
 * module that Alchemy writes it is `process.env.<name>`, as in a hand-written
 * `auth.config.ts`. The stack names the variable, and the backend reads its
 * value.
 */
export interface EnvironmentVariable {
  readonly environmentVariable: string;
}

/**
 * Names an environment variable of the deployment, for a value that the
 * backend reads at the push and not Alchemy at the deploy.
 *
 * **Example:** A JWKS that is a variable of the deployment
 * ```typescript
 * auth: {
 *   providers: [
 *     {
 *       type: "customJwt",
 *       issuer: "https://auth.example.com",
 *       jwks: Convex.environmentVariable("AUTH_JWKS"),
 *       algorithm: "RS256",
 *       applicationID: "my-app",
 *     },
 *   ],
 * }
 * ```
 */
export const environmentVariable = (name: string): EnvironmentVariable => ({
  environmentVariable: name,
});

/** Whether a value of the auth config names a variable of the deployment. */
export const isEnvironmentVariable = (value: unknown): value is EnvironmentVariable =>
  typeof value === "object" &&
  value !== null &&
  "environmentVariable" in value &&
  typeof value.environmentVariable === "string";

/** A value of the auth config: the text itself, or the variable of the deployment that holds it. */
export type AuthValue = string | EnvironmentVariable;

/**
 * An authentication provider whose tokens the deployment takes: the forms of
 * Convex's `auth.config.ts`. An OIDC provider has `domain` and
 * `applicationID`. A custom JWT provider has `type: "customJwt"`.
 *
 * @see https://docs.convex.dev/auth/advanced/custom-auth
 * @see https://docs.convex.dev/auth/advanced/custom-jwt
 */
export type AuthProvider =
  | {
      /** The domain of the OIDC provider. */
      readonly domain: AuthValue;
      /** A token must have this value in its audiences. */
      readonly applicationID: AuthValue;
      readonly type?: never;
    }
  | {
      readonly type: "customJwt";
      /** The issuer of the tokens. */
      readonly issuer: AuthValue;
      /** The address of the JWKS. A `data:` URI holds the keys themselves. */
      readonly jwks: AuthValue;
      readonly algorithm: "RS256" | "ES256";
      /** A token must have this value in its audiences. Convex warns against leaving it out. */
      readonly applicationID?: AuthValue;
      readonly domain?: never;
    };

/** `auth` of `Convex.Functions`: the default export of Convex's `auth.config.ts`. */
export interface AuthConfig {
  readonly providers: ReadonlyArray<AuthProvider>;
}
