import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { Maintainer, Membership, NotAMaintainer } from "./Board/Maintainer.ts";

/**
 * The maintainers, from the `MAINTAINERS` secret: `name:token` pairs
 * separated by commas, such as `ada:3f9c2e…,triage-bot:`. A name with no
 * token is a maintainer that can't sign in, like the triage bot, which is
 * the only maintainer until the secret is set.
 */
const listed = Config.Redacted("MAINTAINERS").pipe(
  Config.withDefault(Redacted.make("triage-bot:")),
);

export const Maintainers = Effect.map(listed, (secret) => {
  const tokens = new Map(
    Redacted.value(secret)
      .split(",")
      .filter((pair) => pair.trim().length > 0)
      .map((pair) => {
        const [name = "", token = ""] = pair.split(":");
        return [name.trim(), token.trim()] as const;
      }),
  );
  return {
    /** Whether `name` is a maintainer now. */
    has: (name: string) => tokens.has(name),
    /** The maintainer a bearer token signs in as. */
    signedIn: (authorization: string | undefined) =>
      Option.fromNullishOr(
        [...tokens].find(
          ([, token]) => token.length > 0 && authorization === `Bearer ${token}`,
        )?.[0],
      ),
  };
});

/** Lets a call through only while whoever it is for is a maintainer. */
export const MembershipLive = Layer.effect(
  Membership,
  Effect.gen(function* () {
    const maintainers = yield* Maintainers;
    return (call) =>
      Effect.flatMap(Effect.service(Maintainer), (maintainer) =>
        maintainers.has(maintainer) ? call : Effect.fail(new NotAMaintainer({ maintainer })),
      );
  }),
);
