import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { CurrentCall, NotSignedIn, RequireUser, Traced } from "./middleware.ts";

export const TracedLive = Layer.succeed(Traced, (next, call) =>
  next.pipe(Effect.provideService(CurrentCall, { path: call.path })),
);

export const RequireUserLive = Layer.succeed(RequireUser, (next) =>
  Effect.gen(function* () {
    if (Option.isNone(yield* Convex.identity)) return yield* new NotSignedIn();
    return yield* next;
  }),
);
