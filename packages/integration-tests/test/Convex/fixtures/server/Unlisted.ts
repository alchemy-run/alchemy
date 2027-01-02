import * as Convex from "@alchemy.run/convex";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Counter } from "../effect-modules/src/hits.ts";
import { Archive, Copy } from "./archive.ts";
import { Headlines } from "./headlines.ts";
import { Publish } from "./publish.ts";
import { Read } from "./read.ts";

const entry = { headline: "Lost" };
const Messages = Schema.Array(Schema.String);

/** The message of the defect, or "worked". */
const outcome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as("worked"),
    Effect.catchCause((cause) =>
      Effect.succeed(
        Cause.prettyErrors(cause)
          .map((error) => error.message)
          .join(),
      ),
    ),
  );

class Use extends Convex.Mutation<Use>()("unlisted:use", { returns: Messages }) {}
const UseLive = Layer.succeed(Use, () =>
  Effect.all([
    outcome(Headlines.insert(entry)),
    outcome(Headlines.query().collect),
    outcome(Convex.run(Read)),
    outcome(Convex.schedule(Publish)),
    outcome(Archive.run(Copy, entry)),
    outcome(Convex.callMutation(Counter.api.public.add, { name: "hits", count: 1 })),
  ]),
);

class Route extends Convex.HttpAction<Route>()({
  method: "GET",
  path: "/use",
  success: Messages,
}) {}
const RouteLive = Layer.succeed(Route, () =>
  Effect.all([outcome(Convex.run(Read)), outcome(Convex.run(Use))]),
);

// The handlers use a table, functions and components that are not on the lists.
// The export has another name than the server.
export const Backend = Convex.Server("Unlisted", { functions: [Use], http: [Route] });
export default Backend.make({ main: import.meta.url }, Layer.mergeAll(UseLive, RouteLive));
