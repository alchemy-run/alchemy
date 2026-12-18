import * as Cache from "effect/Cache";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { ConfigError, SystemError } from "../RuntimeError.shared.ts";

export class Access extends Context.Service<
  Access,
  {
    readonly getAccessHeaders: (
      domain: string,
    ) => Effect.Effect<Record<string, string>, ConfigError | SystemError>;
  }
>()("cloudflare-runtime/remote-bindings/Access") {}

/** How long the probe waits for a host to answer before treating it as not behind Access. */
const PROBE_TIMEOUT = "10 seconds";

export const layer = Layer.effect(
  Access,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const usesAccessCache = yield* Cache.makeWith(
      // An application with a login redirects to the team's
      // `cloudflareaccess.com` page; one that admits only service tokens has
      // no login and answers 403. Both name the application in `cf-access-aud`.
      (domain: string) =>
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
      {
        capacity: Infinity,
        // Only an answer is cached: a probe that fails or times out is asked
        // again on the next call.
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      },
    );
    // Intentional: a host that doesn't answer (timeout, DNS, network blip) is
    // "doesn't use Access" for this call, so a transient hiccup never pops a
    // login prompt. This mirrors workers-sdk's behavior.
    const domainUsesAccess = (domain: string) =>
      Cache.get(usesAccessCache, domain).pipe(Effect.orElseSucceed(() => false));
    const login = (domain: string) =>
      ChildProcess.make("cloudflared", ["access", "login", domain]).pipe(
        (command) => spawner.spawn(command),
        Effect.flatMap((process) => process.stdout.pipe(Stream.decodeText(), Stream.mkString)),
        Effect.mapError((error) =>
          SystemError.make({
            subtag: "CloudflaredMissing",
            message: `The domain "${domain}" uses Cloudflare Access but the \`cloudflared\` CLI could not be invoked.`,
            hint: "Install cloudflared from https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation, or set CLOUDFLARE_ACCESS_CLIENT_ID and CLOUDFLARE_ACCESS_CLIENT_SECRET.",
            cause: error,
          }),
        ),
        Effect.flatMap((stdout) => {
          const matches = stdout.match(/fetched your token:\r?\n\r?\n(.*)/m);
          const token = matches?.[1]?.trim();
          return token
            ? Effect.succeed({ Cookie: `CF_Authorization=${token}` })
            : Effect.fail(
                SystemError.make({
                  subtag: "CloudflaredAuth",
                  message: "Failed to extract a token from `cloudflared access login`.",
                  hint: "Try running `cloudflared access login <domain>` manually to debug.",
                  detail: { stdout },
                }),
              );
        }),
        Effect.scoped,
      );

    const getEnv = (name: string) =>
      Config.String(name).pipe(Effect.catchTag("ConfigError", () => Effect.undefined));

    return Access.of({
      getAccessHeaders: Effect.fn(function* (domain) {
        const usesAccess = yield* domainUsesAccess(domain);
        if (!usesAccess) {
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
          return yield* ConfigError.make({
            subtag: "AccessTokenIncomplete",
            message:
              "Both CLOUDFLARE_ACCESS_CLIENT_ID and CLOUDFLARE_ACCESS_CLIENT_SECRET must be set to use Access service-token authentication.",
            hint: `Only ${
              clientId !== undefined
                ? "CLOUDFLARE_ACCESS_CLIENT_ID"
                : "CLOUDFLARE_ACCESS_CLIENT_SECRET"
            } was found. Set the missing variable, unset both to fall back to interactive login, or remove the value to disable service-token auth.`,
          });
        }

        return yield* login(domain);
      }),
    });
  }),
);
