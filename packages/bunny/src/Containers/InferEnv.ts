import type { InferEnv as InferScriptEnv } from "../Scripting/InferEnv.ts";

/**
 * The environment of an async {@link Application}'s program, typed from the
 * application's `env` prop. bunny.net delivers every entry as an environment
 * variable of the container, so each is a `string` on `process.env`.
 *
 * @example
 * ```typescript
 * export const Api = Bunny.Containers.Application("Api", {
 *   main: "./src/server.ts",
 *   env: { GREETING: "hello", API_KEY: Config.Redacted("API_KEY") },
 *   push: { repository: "ghcr.io/acme/api" },
 * });
 * export type ApiEnv = Bunny.Containers.InferEnv<typeof Api>;
 * // { readonly GREETING: string; readonly API_KEY: string }
 * ```
 */
export type InferEnv<A> = InferScriptEnv<A>;
