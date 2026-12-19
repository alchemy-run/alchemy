import * as Context from "effect/Context";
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

/** The factory behind `Convex.Query`, `Convex.Mutation` and `Convex.Action`. */
export const declare =
  <Kind extends FunctionKind>(kind: Kind) =>
  <Self>() =>
  <
    const Path extends string,
    Args extends Codec,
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
        args: spec.args,
        returns: spec.returns as Returns,
        error: spec.error as Error,
        internal: (spec.internal ?? false) as Internal,
        runtime: spec.runtime ?? "default",
      } satisfies FunctionDeclaration<Kind, Path, Args, Returns, Error, Internal>,
    );
