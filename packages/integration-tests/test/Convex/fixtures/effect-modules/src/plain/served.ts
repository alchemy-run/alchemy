// What a library on top of Convex makes for a file of ready functions: a
// class that knows the names and kinds of the functions, and serves each one.
import type { FunctionKind } from "@alchemy.run/convex/Function";
import type { ServedHttpModule } from "@alchemy.run/convex/HttpModule";
import { type ModuleRuntime, ModuleTypeId, type ServedModule } from "@alchemy.run/convex/Module";
import type {
  HttpRouter,
  RegisteredAction,
  RegisteredMutation,
  RegisteredQuery,
} from "convex/server";

type Registered =
  | RegisteredQuery<"public" | "internal", any, Promise<any>>
  | RegisteredMutation<"public" | "internal", any, Promise<any>>
  | RegisteredAction<"public" | "internal", any, Promise<any>>;

const kindOf = (fn: Registered): FunctionKind =>
  "isQuery" in fn ? "query" : "isMutation" in fn ? "mutation" : "action";

export const servedModule = (
  main: string,
  functions: Readonly<Record<string, Registered>>,
  runtime: ModuleRuntime = "default",
): ServedModule & (new (_: never) => {}) =>
  class {
    static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
    static readonly kind = "functions";
    static readonly main = main;
    static readonly runtime = runtime;
    static readonly exports = Object.entries(functions).map(([name, fn]) => ({
      name,
      kind: kindOf(fn),
    }));
    static readonly serve = (name: string) => {
      const fn = functions[name];
      if (fn === undefined) throw new Error(`${main} serves no function "${name}".`);
      return fn;
    };
  };

export const servedHttp = (
  main: string,
  router: HttpRouter,
): ServedHttpModule & (new (_: never) => {}) =>
  class {
    static readonly [ModuleTypeId]: typeof ModuleTypeId = ModuleTypeId;
    static readonly kind = "http";
    static readonly main = main;
    static readonly serve = () => router;
  };
