import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import { Region } from "@distilled.cloud/aws/Region";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

export const tags = ["provider:aws", "provider:aws:appmonetization", "live"];

/**
 * AWS App Monetization has an endpoint only in US East (Ohio): out-of-band
 * verification calls must target it whatever region the stack deploys to.
 */
export const pin = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(Region, Effect.succeed("us-east-2")));

class AppStillExists extends Data.TaggedError("AppStillExists")<{ readonly appId: string }> {}

/** Fails until `getApp` reports the app gone. */
export const assertAppDeleted = (appId: string) =>
  pin(appmonetization.getApp({ appId })).pipe(
    Effect.flatMap(() => Effect.fail(new AppStillExists({ appId }))),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({
      while: (error) => error._tag === "AppStillExists",
      schedule: Schedule.spaced("2 seconds"),
      times: 10,
    }),
  );
