import { unwrapRedactedMarker } from "alchemy/RuntimeContext";
import { redactText } from "alchemy/Util/Redaction";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import type { AuthKitSettings } from "./bundle/projectConfig.ts";

/** WorkOS AuthKit could not be set up. Nothing was pushed. */
export class AuthKitSetupFailed extends Data.TaggedError("AuthKitSetupFailed")<{
  readonly message: string;
}> {}

const failed = (message: string) => new AuthKitSetupFailed({ message });

const API = "https://api.workos.com/user_management";
const ALREADY_THERE = /already exists|duplicate_cors_origin/;

/** Replace each `${prefix.NAME}` in the settings. Other text stays as it is. */
const fill = <E, R>(
  settings: AuthKitSettings,
  prefix: string,
  valueOf: (name: string) => Effect.Effect<string, E, R>,
) => {
  const one = Effect.fn(function* (text: string) {
    let filled = text;
    for (const [template, name] of text.matchAll(/\$\{([^}]+)\}/g)) {
      if (!name!.startsWith(prefix)) continue;
      const value = yield* valueOf(name!.slice(prefix.length));
      filled = filled.replace(template, () => value);
    }
    return filled;
  });
  const { redirectUris = [], appHomepageUrl, corsOrigins = [] } = settings;
  return Effect.all({
    redirectUris: Effect.forEach(redirectUris, one),
    appHomepageUrl: appHomepageUrl === undefined ? Effect.undefined : one(appHomepageUrl),
    corsOrigins: Effect.forEach(corsOrigins, one),
  });
};

/** `${buildEnv.NAME}` in `convex.json` reads a variable of the deploying machine. */
export const fillBuildEnv = (settings: AuthKitSettings) =>
  fill(settings, "buildEnv.", (name) =>
    Config.NonEmptyString(name).pipe(
      Effect.mapError(() =>
        failed(`authKit in convex.json reads \${buildEnv.${name}}, which is not set.`),
      ),
    ),
  );

/**
 * Add the settings to the WorkOS environment that the deployment's variables
 * name, as `convex deploy` does. It removes nothing that WorkOS already has.
 */
export const setUpAuthKit = Effect.fn(function* (
  settings: AuthKitSettings,
  env: Readonly<Record<string, string | undefined>>,
) {
  // A variable that a Layer bound is stored wrapped, as the functions read it.
  const variable = (name: string) => {
    const value = env[name];
    return value === undefined ? undefined : unwrapRedactedMarker(value);
  };
  const apiKey = variable("WORKOS_API_KEY");
  if (!apiKey || !variable("WORKOS_CLIENT_ID")) {
    return yield* failed(
      "AuthKit needs WORKOS_CLIENT_ID and WORKOS_API_KEY. Set both in `env` of Convex.Functions.",
    );
  }
  // An address can hold the key, as `convex deploy` allows, so no message shows it.
  const safe = (text: string) => redactText(text, [apiKey], "[REDACTED]");
  const { redirectUris, appHomepageUrl, corsOrigins } = yield* fill(settings, "", (name) => {
    const value = name.startsWith("authEnv.WORKOS_") ? variable(name.slice("authEnv.".length)) : "";
    return value
      ? Effect.succeed(value)
      : Effect.fail(failed(`authKit reads \${${name}}, which has no value.`));
  });

  const http = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(
      flow(HttpClientRequest.prependUrl(API), HttpClientRequest.bearerToken(apiKey)),
    ),
    HttpClient.retryTransient({ schedule: Schedule.exponential("500 millis"), times: 4 }),
  );
  const send = Effect.fn(function* (
    what: string,
    request: HttpClientRequest.HttpClientRequest,
    body: Record<string, string>,
    accepted: (status: number, text: string) => boolean,
  ) {
    const { status, text } = yield* http
      .execute(request.pipe(HttpClientRequest.bodyJsonUnsafe(body)))
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({ status: response.status, text })),
        ),
        Effect.mapError((error) =>
          failed(safe(`WorkOS did not answer for ${what}: ${error.message}`)),
        ),
      );
    if (status < 300) return true;
    if (accepted(status, text)) return false;
    return yield* failed(safe(`WorkOS refused ${what} (${status}): ${text}`));
  });
  const exists = (status: number, text: string) =>
    (status === 409 || status === 422) && ALREADY_THERE.test(text);

  for (const uri of redirectUris) {
    yield* send(
      `the redirect URI ${uri}`,
      HttpClientRequest.post("/redirect_uris"),
      { uri },
      exists,
    );
  }
  if (appHomepageUrl !== undefined) {
    const url = appHomepageUrl;
    const homepage = HttpClientRequest.put("/app_homepage_url");
    // WorkOS refuses some addresses, such as localhost. The CLI goes on too.
    const taken = yield* send(`the homepage ${url}`, homepage, { url }, (status) => status === 422);
    if (!taken) {
      yield* Effect.logWarning(safe(`WorkOS does not take ${url} as the app homepage URL.`));
    }
  }
  for (const origin of corsOrigins) {
    yield* send(
      `the CORS origin ${origin}`,
      HttpClientRequest.post("/cors_origins"),
      { origin },
      exists,
    );
  }
});
