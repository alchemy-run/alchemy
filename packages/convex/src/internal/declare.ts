import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import type {
  Codec,
  FunctionDeclaration,
  FunctionKind,
  FunctionSpec,
  Implementation,
} from "../Function.ts";

// A path is unique only within one app or component. Effect keys share a
// namespace across all Layers, including those from other copies of this package.
// This counter is local to the JS runtime and never enters state or a push.
const counter = Symbol.for("@alchemy.run/convex/FunctionId");
const ids = ((globalThis as { [counter]?: { next: number } })[counter] ??= { next: 0 });

/** The service key of a declaration. It names the list of the server where the declaration belongs. */
export const declarationKey = <
  const List extends "functions" | "http" | "components",
  const Name extends string,
>(
  list: List,
  name: Name,
) => `Convex.${list}/${++ids.next}/${name}` as const;

/** The list and the name in a key from {@link declarationKey}. */
export const readDeclarationKey = (key: string) => {
  const [, list, name] = /^Convex\.(functions|http|components)\/\d+\/(.+)$/s.exec(key) ?? [];
  return list === undefined || name === undefined ? undefined : { list, name };
};

const NoArgs = Schema.Struct({});

/** The factory behind `Convex.Query`, `Convex.Mutation` and `Convex.Action`. */
export const declare =
  <Kind extends FunctionKind>(kind: Kind) =>
  <Self>() =>
  <
    const Path extends string,
    Args extends Codec = typeof NoArgs,
    Returns extends Codec | undefined = undefined,
    Error extends Codec | undefined = undefined,
    const Internal extends boolean = false,
  >(
    path: Path,
    spec: FunctionSpec<Args, Returns, Error, Internal>,
  ) =>
    Object.assign(
      Context.Service<Self, Implementation<Kind, Args, Returns, Error>>()(
        declarationKey("functions", path),
      ),
      {
        kind,
        path,
        // Without `args`, the type parameter is its default.
        args: (spec.args ?? NoArgs) as Args,
        returns: spec.returns as Returns,
        error: spec.error as Error,
        internal: (spec.internal ?? false) as Internal,
      } satisfies FunctionDeclaration<Kind, Path, Args, Returns, Error, Internal>,
    );
