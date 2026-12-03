import * as Domain from "@alchemy.run/domain";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

/** Who a call to the board is for: a maintainer of the repository, or its triage bot. */
export class Maintainer extends Domain.RequestContext<Maintainer>()(
  "Board/Maintainer",
  Schema.String,
) {}

export class Unauthenticated extends Domain.Rejection("Unauthenticated") {}

/**
 * Says who is calling. A session needs no Layer for it: what the session
 * was started as answers it.
 */
export class Session extends RpcMiddleware.Service<Session, { provides: Maintainer }>()(
  "Board/Session",
  { error: Unauthenticated },
) {}

export class NotAMaintainer extends Domain.Rejection("NotAMaintainer", {
  maintainer: Schema.String,
}) {}

/** Refuses whoever is no longer a maintainer, on every call. */
export class Membership extends RpcMiddleware.Service<Membership, { requires: Maintainer }>()(
  "Board/Membership",
  { error: NotAMaintainer },
) {}
