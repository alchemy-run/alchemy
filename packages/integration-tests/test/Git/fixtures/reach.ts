/**
 * How a git suite's `git` reaches the host it tests: straight to it, or
 * through a sandbox gateway's proxy (`GIT_TEST_GATEWAY`, see `stack.ts`).
 * The suites build their remotes and their commands' environment from
 * this, so every case runs unchanged either way.
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

/** What a deployed git test stack answers. */
export interface Deployed {
  /** The git host itself: the REST plane is always called here. */
  readonly url: string;
  /** A Worker that answers with the host as an origin of its gateway. */
  readonly gateway?: string | undefined;
}

const Origin = Schema.Struct({
  url: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
});

/** `git`'s configuration, passed in its environment, that sends `headers`. */
const headerEnv = (headers: Readonly<Record<string, string>>): Record<string, string> => {
  const entries = Object.entries(headers);
  return {
    GIT_CONFIG_COUNT: String(entries.length),
    ...Object.fromEntries(
      entries.flatMap(([name, value], index) => [
        [`GIT_CONFIG_KEY_${index}`, "http.extraHeader"],
        [`GIT_CONFIG_VALUE_${index}`, `${name}: ${value}`],
      ]),
    ),
  };
};

export const makeReach = <E, R>(stack: Effect.Effect<Deployed, E, R>) => {
  /** Where git's requests go, and the environment its commands need. */
  const origin = Effect.gen(function* () {
    const deployed = yield* stack;
    if (deployed.gateway === undefined) return { base: deployed.url, env: {} };
    const client = yield* HttpClient.HttpClient;
    // A gateway's token for an origin stops working after 15 minutes, so
    // it is read again for each command.
    const answered = yield* client.get(deployed.gateway).pipe(
      Effect.timeout("25 seconds"),
      Effect.flatMap((response) =>
        response.status === 200
          ? response.json
          : Effect.flatMap(response.text, (body) =>
              Effect.fail(
                new Error(`the gateway client answered ${response.status}: ${body.slice(0, 2000)}`),
              ),
            ),
      ),
      Effect.flatMap(Schema.decodeUnknownEffect(Origin)),
      Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }),
      Effect.orDie,
    );
    return { base: answered.url, env: headerEnv(answered.headers) };
  });
  return {
    env: Effect.map(origin, (origin) => origin.env),
    /**
     * The scheme and authority-with-path git's URLs start with: a suite
     * writes `${protocol}//x:${token}@${host}/${owner}/${repo}.git`.
     */
    parsed: Effect.map(origin, ({ base }) => {
      const parsed = new URL(base);
      return {
        protocol: parsed.protocol,
        host: `${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`,
      };
    }),
    /** The remote of `owner/repo`, authenticated as `token`. */
    remote: (token: string, owner: string, repo: string) =>
      Effect.map(origin, ({ base }) => {
        const parsed = new URL(base);
        const path = parsed.pathname.replace(/\/+$/, "");
        return `${parsed.protocol}//x:${token}@${parsed.host}${path}/${owner}/${repo}.git`;
      }),
  };
};
