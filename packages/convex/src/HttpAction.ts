import type { RoutableMethod } from "convex/server";
import * as Context from "effect/Context";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import type * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import type * as Schema from "effect/Schema";
import type { ServicesOf } from "./Function.ts";
import { nextDeclarationId } from "./internal/declare.ts";

type Fields = Schema.Top | Schema.Struct.Fields;

// Effect checks that the path names match the params and that errors are
// non-streaming. These two checks are the same for every HTTP method.
type RouteOptions<
  Path extends `/${string}`,
  Params extends Fields & HttpApiEndpoint.ParamsConstraint,
  Error extends HttpApiEndpoint.ErrorConstraint,
> = Pick<
  NonNullable<
    Parameters<
      typeof HttpApiEndpoint.get<string, Path, Params, never, never, never, never, Error>
    >[2]
  >,
  "params" | "error"
>;

/**
 * Declare a typed HTTP action on a server or local component. List it in
 * `http` and supply its handler in `make`, just like a query or mutation.
 * Effect decodes the request and encodes the result using the endpoint schemas.
 *
 * ```typescript
 * class Health extends Convex.HttpAction<Health>()({
 *   method: "GET", path: "/health", success: Schema.String,
 * }) {}
 * const HealthLive = Layer.succeed(Health, () => Effect.succeed("ok"));
 * ```
 */
export const HttpAction =
  <Self>() =>
  <
    const Method extends RoutableMethod,
    const Path extends `/${string}`,
    Params extends Fields & HttpApiEndpoint.ParamsConstraint = never,
    Query extends Fields = never,
    Payload extends HttpApiEndpoint.PayloadConstraintCodecs<Method> = never,
    Headers extends Fields = never,
    const Success extends HttpApiEndpoint.SuccessConstraint = HttpApiSchema.NoContent,
    const Error extends HttpApiEndpoint.ErrorConstraint = never,
  >(
    spec: {
      readonly method: Method;
      readonly path: Path;
      readonly query?: Query;
      readonly payload?: Payload;
      readonly headers?: Headers;
      readonly success?: Success;
    } & RouteOptions<Path, Params, Error>,
  ) => {
    const { method, path } = spec;
    const endpoint = HttpApiEndpoint.make(method)<
      `${Method} ${Path}`,
      Path,
      Params,
      Query,
      Payload,
      Headers,
      Success,
      Error
    >(`${method} ${path}`, path, spec);
    type Handler = HttpApiEndpoint.Handler<typeof endpoint, never, ServicesOf<"action">>;
    return Object.assign(
      Context.Service<Self, Handler>()(
        `Convex.HttpAction/${nextDeclarationId()}/${method} ${path}`,
      ),
      { method, path, endpoint },
    );
  };
