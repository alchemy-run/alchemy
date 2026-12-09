import * as FunctionImpl_ from "@confect/server/FunctionImpl";
import * as GroupImpl_ from "@confect/server/GroupImpl";
import * as MiddlewareImpl_ from "@confect/server/MiddlewareImpl";
import type nodeActionDependencies from "../dependencies.nodeAction";
import type * as Layer from "effect/Layer";
import type schema from "./schema";

/**
 * Builders for a group's implementation layer. Start with
 * `GroupImpl.make(groupSpec)`, provide the function and middleware layers, then
 * call `GroupImpl.finalize` to check completeness. A group may leave unprovided
 * the services of the root dependencies: those every function in the group gets from
 * `confect/dependencies.nodeAction.ts`.
 *
 * @category constructors
 */
export const GroupImpl = GroupImpl_.builder<Layer.Layer<never>, { readonly nodeAction: typeof nodeActionDependencies; }>();
/**
 * Builder for a function implementation layer. Pass the group spec, function name,
 * and handler to `FunctionImpl.make`. The handler receives decoded arguments and
 * services typed to this application's database. It may also use the services
 * of the root dependencies for its own function type, the default export of
 * `confect/dependencies.nodeAction.ts`.
 *
 * @category constructors
 */
export const FunctionImpl = FunctionImpl_.builder<typeof schema, { readonly nodeAction: typeof nodeActionDependencies; }>();
/**
 * Builders for middleware implementation layers typed to this application's
 * database. Use `make` to share an implementation, `makeByFunctionType` for
 * distinct handlers, or `provides` to supply the service declared by the
 * middleware spec.
 *
 * @category constructors
 */
export const MiddlewareImpl = MiddlewareImpl_.builder<typeof schema>();
