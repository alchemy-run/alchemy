import * as Effect from "effect/Effect";
import { BadRequestProblem } from "effect/http-api/HttpApiError";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as Layer from "effect/Layer";

/**
 * Effect's problem details name each wrong field of a request and what its
 * schema expects. The schema of a header can hold a secret, so this answers
 * an invalid header first, without them.
 */
export class InvalidHeader extends HttpApiMiddleware.Service<InvalidHeader>()(
  "Convex.InvalidHeader",
  { error: BadRequestProblem },
) {}

export const invalidRequests = Layer.merge(
  HttpApiMiddleware.layerProblemDetails({ includeDetails: true }),
  HttpApiMiddleware.layerSchemaErrorTransform(InvalidHeader, (error) =>
    Effect.fail(
      error.kind === "Headers"
        ? BadRequestProblem.make({ detail: "A header is missing or invalid" })
        : error,
    ),
  ),
);
