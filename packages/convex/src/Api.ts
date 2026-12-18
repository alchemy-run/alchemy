import { anyApi, type ApiFromModules, type FilterApi, type FunctionReference } from "convex/server";
import type { FunctionEntry, ServedFunction } from "./Serve.ts";

type PathOf<Fns extends ReadonlyArray<ServedFunction>> =
  Fns[number] extends ServedFunction<infer F> ? F["path"] : never;

/** The function that Convex registered under `Path`. Its arguments are lost in an intersection. */
type RegisteredAt<Fn, Path extends string> =
  Fn extends ServedFunction<FunctionEntry & { readonly path: Path }, infer Registered>
    ? Registered
    : never;

type ModuleOf<Path extends string> = Path extends `${infer Module}:${string}` ? Module : never;

type NameOf<Path extends string, Module extends string> = Path extends `${Module}:${infer Name}`
  ? Name
  : never;

/** The functions of `Fns` by module and export name, as the files of a `convex/` folder export them. */
export type ModulesOf<Fns extends ReadonlyArray<ServedFunction>> = {
  [Module in ModuleOf<PathOf<Fns>>]: {
    [Name in NameOf<PathOf<Fns>, Module>]: RegisteredAt<Fns[number], `${Module}:${Name}`>;
  };
};

/** The public functions of `Fns`, as `api` of `convex/_generated/api` types them. */
export type ApiFromFunctions<Fns extends ReadonlyArray<ServedFunction>> = FilterApi<
  ApiFromModules<ModulesOf<Fns>>,
  FunctionReference<any, "public">
>;

/**
 * The typed `api` of an app without a `convex/` folder, for `useQuery`,
 * `useMutation` and every other Convex client. Import only the type of the
 * list, so no server code reaches the browser.
 *
 * **Example:** A React component
 * ```typescript
 * import { api as apiOf } from "@alchemy.run/convex/Api";
 * import type { functions } from "../backend/functions.ts";
 *
 * const api = apiOf<typeof functions>();
 * const messages = useQuery(api.messages.list, { channel: "general" });
 * ```
 */
export const api = <const Fns extends ReadonlyArray<ServedFunction>>(): ApiFromFunctions<Fns> =>
  // Convex's own generated `api` is this proxy with a type.
  anyApi as unknown as ApiFromFunctions<Fns>;
