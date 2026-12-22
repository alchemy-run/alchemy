import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import type {
  Codec,
  FunctionDeclaration,
  FunctionKind,
  FunctionSpec,
  Handler,
} from "../Function.ts";

// A path is unique only within one app or component. Effect keys share a
// namespace across all Layers, including those from other copies of this package.
// This counter is local to the JS runtime and never enters state or a push.
const counter = Symbol.for("@alchemy.run/convex/FunctionId");
const ids = ((globalThis as { [counter]?: { next: number } })[counter] ??= { next: 0 });

export const nextDeclarationId = () => ++ids.next;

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
      Context.Service<Self, Handler<Kind, Args, Returns, Error>>()(
        `Convex.Function/${nextDeclarationId()}/${path}`,
      ),
      {
        kind,
        path,
        // Without `args`, the type parameter is its default.
        args: (spec.args ?? NoArgs) as Args,
        returns: spec.returns as Returns,
        error: spec.error as Error,
        internal: (spec.internal ?? false) as Internal,
        runtime: spec.runtime ?? "default",
      } satisfies FunctionDeclaration<Kind, Path, Args, Returns, Error, Internal>,
    );
