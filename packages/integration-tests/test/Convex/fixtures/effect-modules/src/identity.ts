// A query that answers who calls it: what the deployment made of the token.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class Whoami extends Convex.Query<Whoami>()("identity:whoami", {
  args: Schema.Struct({}),
  returns: Schema.NullOr(Schema.Struct({ subject: Schema.String, issuer: Schema.String })),
}) {}

export class IdentityModule extends Convex.Module<IdentityModule>()(
  { main: import.meta.url, functions: [Whoami] },
  Layer.succeed(
    Whoami,
    Effect.fn(function* () {
      const identity = yield* Convex.identity;
      return Option.match(identity, {
        onNone: () => null,
        onSome: ({ subject, issuer }) => ({ subject, issuer }),
      });
    }),
  ),
) {}
