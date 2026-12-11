import * as HttpApi from "effect/http-api/HttpApi";
/**
 * The engine's internal API: routes the engine calls on itself, never a
 * user. Register `Git.InternalApiLive` beside public routes, outside user middleware.
 */
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import { HASH_ROUTE } from "../Hasher/Protocol.ts";
import { BUNDLE_ROUTE } from "../Jobs/DeltaBundle.ts";

/**
 * The push pipeline's hashing endpoint (DESIGN §22.7), reached through the
 * Worker's self service binding by the fan-out {@link Hasher} and
 * authenticated with the deploy-time internal secret, never a user
 * credential.
 */
export const HashPart = HttpApiEndpoint.post("hashPart", HASH_ROUTE);

/**
 * Builds a repository's delta-compressed clone bundle (DESIGN §22.19): the
 * Repo DO posts the plan through the self binding, so the CPU-heavy work
 * runs in a stateless Worker, never on the DO's single thread.
 */
export const BuildBundle = HttpApiEndpoint.post("buildBundle", BUNDLE_ROUTE);

/** The internal group, mounted at the root. */
export class Internal extends HttpApiGroup.make("internal", {
  topLevel: true,
}).add(HashPart, BuildBundle) {}

/**
 * The internal API schema. `Git.InternalApiLive` registers its routes using
 * `HttpApiBuilder.layer(Git.InternalApi)` with `Git.InternalLive`.
 */
export class InternalApi extends HttpApi.make("git-internal").add(Internal) {}
