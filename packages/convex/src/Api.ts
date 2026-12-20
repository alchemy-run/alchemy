import { anyApi, type ApiFromModules, type FilterApi, type FunctionReference } from "convex/server";
import type {
  DeclaredFunction,
  ServerFunction,
  ServerFunctions,
} from "./internal/server/definition.ts";
import type { FunctionEntry, Served, ServedFunction } from "./Serve.ts";

type Registered<F> = F extends DeclaredFunction ? ServedFunction<F, Served<F>> : F;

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

/** The served functions of a list, or of a `Convex.Server`. */
export type FunctionsOf<T> =
  T extends ReadonlyArray<ServedFunction>
    ? T
    : T extends ServerFunctions<infer Fns extends ReadonlyArray<ServerFunction>>
      ? { readonly [K in keyof Fns]: Registered<Fns[K]> }
      : never;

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
 *
 * Give it the type of a `Convex.Server` to type the functions it declares:
 * `apiOf<typeof Backend>()`.
 */
export const api = <
  const T extends ReadonlyArray<ServedFunction> | ServerFunctions<ReadonlyArray<ServerFunction>>,
>(): ApiFromFunctions<FunctionsOf<T>> =>
  // Convex's own generated `api` is this proxy with a type.
  anyApi as unknown as ApiFromFunctions<FunctionsOf<T>>;
