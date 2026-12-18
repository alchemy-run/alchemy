// What a push sends to WorkOS for `authKit`, against a stand-in for WorkOS.
import { fillBuildEnv, setUpAuthKit } from "@alchemy.run/convex/internal/authKit";
import { expect, it } from "@alchemy.run/test";
import { packEnvValue } from "alchemy/RuntimeContext";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";

const options = { tags: ["unit", "provider:convex", "local"] };
const env = { WORKOS_CLIENT_ID: "client_1", WORKOS_API_KEY: "sk_test_secret_value" };

/** Answers each path with a status and text, and records what was sent. */
const workos = (answers: Record<string, readonly [number, string]> = {}) => {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const path = url.pathname.replace("/user_management/", "");
      const body =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      expect(url.origin).toBe("https://api.workos.com");
      expect(request.headers.authorization).toBe(`Bearer ${env.WORKOS_API_KEY}`);
      sent.push({ method: request.method, path, body: JSON.parse(body) });
      const [status, text] = answers[path] ?? [200, "{}"];
      return HttpClientResponse.fromWeb(request, new Response(text, { status }));
    }),
  );
  return { sent, layer: Effect.provideService(HttpClient.HttpClient, client) };
};

it.effect(
  "authKit adds its addresses to WorkOS, and one that is there already is fine",
  () =>
    Effect.gen(function* () {
      const { sent, layer } = workos({
        redirect_uris: [422, '{"message":"Redirect URI already exists."}'],
        cors_origins: [409, '{"code":"duplicate_cors_origin"}'],
        app_homepage_url: [422, '{"message":"Invalid URL"}'],
      });
      const settings = yield* fillBuildEnv({
        redirectUris: [
          "https://${buildEnv.HOST}/callback",
          "https://a.test/${authEnv.WORKOS_CLIENT_ID}",
        ],
        appHomepageUrl: "http://localhost:3000",
        corsOrigins: ["https://${buildEnv.HOST}"],
      }).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env: { HOST: "app.test" } }),
        ),
      );
      yield* setUpAuthKit(settings, env).pipe(layer);
      expect(sent).toEqual(
        expect.arrayContaining([
          { method: "POST", path: "redirect_uris", body: { uri: "https://app.test/callback" } },
          { method: "POST", path: "redirect_uris", body: { uri: "https://a.test/client_1" } },
          { method: "PUT", path: "app_homepage_url", body: { url: "http://localhost:3000" } },
          { method: "POST", path: "cors_origins", body: { origin: "https://app.test" } },
        ]),
      );
    }),
  options,
);

it.effect(
  "authKit stops the deploy when WorkOS refuses or a value is missing",
  () =>
    Effect.gen(function* () {
      const { sent, layer } = workos({ redirect_uris: [401, `bad key ${env.WORKOS_API_KEY}`] });
      const refusal = (settings: Parameters<typeof setUpAuthKit>[0], variables = {}) =>
        setUpAuthKit(settings, { ...env, ...variables }).pipe(
          layer,
          Effect.flip,
          Effect.map((error) => error.message),
        );
      const refused = yield* refusal({ redirectUris: ["https://app.test"] });
      expect(refused).toContain("(401)");
      expect(refused).not.toContain(env.WORKOS_API_KEY);
      expect(sent).toHaveLength(1);

      expect(yield* refusal({}, { WORKOS_API_KEY: undefined })).toContain("WORKOS_API_KEY");
      expect(yield* refusal({ corsOrigins: ["${HOST}"] })).toContain("${HOST}");
      const unset = yield* fillBuildEnv({ corsOrigins: ["${buildEnv.HOST}"] }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: {} })),
        Effect.flip,
      );
      expect(unset.message).toContain("${buildEnv.HOST}");
      expect(sent).toHaveLength(1);
    }),
  options,
);

it.effect(
  "authKit reads a key that a Layer bound, and shows it in no message",
  () =>
    Effect.gen(function* () {
      const { sent, layer } = workos({ app_homepage_url: [422, '{"message":"Invalid URL"}'] });
      const messages: string[] = [];
      const logger = Logger.make(({ message }) => {
        messages.push(String(message));
      });
      // The workos stand-in checks that the request carries the key itself.
      const bound = packEnvValue(Redacted.make(env.WORKOS_API_KEY));
      yield* setUpAuthKit(
        { appHomepageUrl: "https://app.test/${authEnv.WORKOS_API_KEY}" },
        { ...env, WORKOS_API_KEY: bound },
      ).pipe(layer, Effect.provideService(Logger.CurrentLoggers, new Set([logger])));
      expect(sent[0]?.body).toEqual({ url: `https://app.test/${env.WORKOS_API_KEY}` });
      expect(messages.join("\n")).toContain("[REDACTED]");
      expect(messages.join("\n")).not.toContain(env.WORKOS_API_KEY);
    }),
  options,
);
