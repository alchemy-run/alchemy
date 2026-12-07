import * as Convex from "@alchemy.run/convex/Server";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";

/** The function being called, which `Traced` gives the handler. */
export class CurrentCall extends Context.Service<CurrentCall, { readonly path: string }>()(
  "fixture/CurrentCall",
) {}

/** Gives the handler the call it runs in. */
export class Traced extends Convex.Middleware<Traced, { provides: CurrentCall }>()("Traced") {}

export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()("NotSignedIn", {}) {}

/** Fails an anonymous call. */
export class RequireUser extends Convex.Middleware<RequireUser, { requires: Convex.Auth }>()(
  "RequireUser",
  { error: NotSignedIn },
) {}

/** Reads the database: only a query or a mutation may list it. */
export class CountMessages extends Convex.Middleware<CountMessages, { requires: Convex.Writer }>()(
  "CountMessages",
) {}
