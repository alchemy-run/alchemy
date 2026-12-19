import { cachedFunction } from "alchemy/Util/cached-function";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export class AccessError extends Schema.TaggedError<AccessError>()("AccessError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class Access extends Context.Service<
  Access,
  {
    readonly getAccessHeaders: (
      domain: string,
    ) => Effect.Effect<Record<string, string>, AccessError>;
  }
>()("alchemy/Cloudflare/Access") {}

/** How long the probe waits for a host to answer before treating it as not behind Access. */
const PROBE_TIMEOUT = "10 seconds";

export const AccessLive = Layer.effect(
  Access,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // An application with a login redirects to the team's
    // `cloudflareaccess.com` page; one that admits only service tokens has no
    // login and answers 403. Both name the application in `cf-access-aud`.
    // Only an answer is cached: a probe that fails or times out is asked again
    // on the next call.
    const probe = yield* cachedFunction((domain: string) =>
      Effect.tryPromise((signal) =>
        // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- probe needs redirect: "manual"; the ambient Http1FetchHttpClient overrides RequestInit, so HttpClient would follow the 302
        fetch(`https://${domain}`, { redirect: "manual", signal }),
      ).pipe(
        Effect.map(
          (response) =>
            response.headers.has("cf-access-aud") ||
            (response.status === 302 &&
              (response.headers.get("location")?.includes("cloudflareaccess.com") ?? false)),
        ),
        // A slow network can take seconds to reach the edge.
        Effect.timeout(PROBE_TIMEOUT),
      ),
    );
    // A host that doesn't answer is "no Access" for this call, not a defect.
    const domainUsesAccess = (domain: string) =>
      probe(domain).pipe(Effect.orElseSucceed(() => false));
    const login = (domain: string) =>
      ChildProcess.make("cloudflared", ["access", "login", domain]).pipe(
        (command) => spawner.spawn(command),
        Effect.flatMap((process) => process.stdout.pipe(Stream.decodeText(), Stream.mkString)),
        Effect.mapError((error) =>
          AccessError.make({
            message:
              `The domain "${domain}" uses Cloudflare Access, but \`cloudflared\` is not installed. ` +
              `Please install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation.`,
            cause: error,
          }),
        ),
        Effect.flatMap((stdout) => {
          const matches = stdout.match(/fetched your token:\r?\n\r?\n(.*)/m);
          const token = matches?.[1]?.trim();
          return token
            ? Effect.succeed({ Cookie: `CF_Authorization=${token}` })
            : Effect.fail(
                AccessError.make({
                  message: "Failed to authenticate with Cloudflare Access",
                }),
              );
        }),
        Effect.scoped,
      );

    const getEnv = (name: string) =>
      Config.String(name)

        .pipe(Effect.catchTag("ConfigError", () => Effect.undefined));

    return Access.of({
      getAccessHeaders: Effect.fn(function* (domain) {
        if (!(yield* domainUsesAccess(domain))) {
          return {};
        }
        const clientId = yield* getEnv("CLOUDFLARE_ACCESS_CLIENT_ID");
        const clientSecret = yield* getEnv("CLOUDFLARE_ACCESS_CLIENT_SECRET");
        if (clientId && clientSecret) {
          return {
            "CF-Access-Client-Id": clientId,
            "CF-Access-Client-Secret": clientSecret,
          } as Record<string, string>;
        }

        if (clientId !== undefined || clientSecret !== undefined) {
          yield* Effect.logWarning(
            "Both CLOUDFLARE_ACCESS_CLIENT_ID and CLOUDFLARE_ACCESS_CLIENT_SECRET must be set to use Access Service Token authentication. " +
              `Only ${
                clientId !== undefined
                  ? "CLOUDFLARE_ACCESS_CLIENT_ID"
                  : "CLOUDFLARE_ACCESS_CLIENT_SECRET"
              } was found.`,
          );
        }

        return yield* login(domain);
      }),
    });
  }),
);
