import { PassThrough } from "node:stream";
import type { CloudflareAuthConfig } from "@alchemy.run/cloudflare/Auth/AuthConfig";
import { CloudflareAuth } from "@alchemy.run/cloudflare/Auth/AuthProvider";
import { OAUTH_CLIENT_ID } from "@alchemy.run/cloudflare/Auth/OAuthClient";
import { ALL_SCOPE_IDS } from "@alchemy.run/cloudflare/Auth/OAuthScopes";
import { expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProvidersLive, getAuthProvider } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import * as Interaction from "alchemy/Interaction";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";

const expired: CloudflareAuthConfig = {
  method: "oauth",
  scopes: ["zone.read"],
  accountId: "0123456789abcdef0123456789abcdef",
  clientId: OAUTH_CLIENT_ID,
  access: "spent-access",
  refresh: "spent-refresh",
  expires: 0,
};

/** Run `effect` with `ALCHEMY_HOME` at a scoped temp directory, over the ambient config. */
const withTempAlchemyHome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const ambient = yield* ConfigProvider.ConfigProvider;
    return yield* effect.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.orElse(ConfigProvider.fromUnknown({ ALCHEMY_HOME: home }), ambient),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.live(
  "an interrupt during an OAuth refresh still saves the rotated refresh token",
  () =>
    Effect.gen(function* () {
      yield* Layer.build(CloudflareAuth);
      const provider = yield* getAuthProvider<CloudflareAuthConfig, unknown>("Cloudflare");

      // Cloudflare has rotated the token by the time it answers, slowly.
      let requested = false;
      const fetch = (async () => {
        requested = true;
        await new Promise((resolve) => setTimeout(resolve, 300));
        return Response.json({
          access_token: "new-access",
          refresh_token: "new-refresh",
          expires_in: 3600,
          scope: "zone.read",
        });
      }) as unknown as typeof globalThis.fetch;
      let saved: CloudflareAuthConfig | undefined;
      const read = yield* provider
        .read("refresh-interrupt", Effect.succeed(expired), (config) =>
          Effect.sync(() => {
            saved = config;
          }),
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch), Effect.forkChild);

      yield* Effect.sleep("100 millis");
      expect(requested).toBe(true);
      yield* Fiber.interrupt(read);

      expect(saved).toMatchObject({ access: "new-access", refresh: "new-refresh" });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(AuthProvidersLive, CredentialsStoreLive).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)),
        ),
      ),
      // Profile locks and credentials live under ALCHEMY_HOME: keep them out
      // of the real one.
      withTempAlchemyHome,
      Effect.provide(Interaction.layerNonInteractive()),
    ),
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:auth"], exclusive: true },
);

/**
 * Cloudflare's device-login endpoints and an account list, answered in
 * process. Refresh grants are refused, as for a spent refresh token, and the
 * scopes each device login asks for are recorded in `requested`.
 */
const deviceLoginFetch = (
  accounts: ReadonlyArray<{ id: string; name: string }>,
  requested: Array<ReadonlyArray<string>>,
) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = new URLSearchParams(request.method === "POST" ? await request.text() : "");
    if (url.pathname === "/oauth2/device/auth") {
      requested.push((body.get("scope") ?? "").split(" "));
      return Response.json({
        device_code: "device-code",
        user_code: "USER-CODE",
        verification_uri: "https://dash.cloudflare.com/oauth2/device/verify",
        verification_uri_complete:
          "https://dash.cloudflare.com/oauth2/device/verify?user_code=USER-CODE",
        expires_in: 600,
        interval: 1,
      });
    }
    if (url.pathname === "/oauth2/token") {
      if (body.get("grant_type") === "refresh_token") {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
        scope: "zone.read",
      });
    }
    if (url.pathname.endsWith("/memberships")) {
      return Response.json({
        success: true,
        errors: [],
        messages: [],
        result: accounts.map((account) => ({ id: `m-${account.id}`, status: "accepted", account })),
        result_info: {
          page: 1,
          per_page: 50,
          count: accounts.length,
          total_count: accounts.length,
          total_pages: 1,
        },
      });
    }
    return new Response("unexpected request", { status: 500 });
  }) as unknown as typeof globalThis.fetch;

const one = { id: "0123456789abcdef0123456789abcdef", name: "Acme" };
const two = { id: "fedcba9876543210fedcba9876543210", name: "Globex" };

/** Log a Cloudflare OAuth profile in without terminal input. */
const headlessLogin = (
  accounts: ReadonlyArray<{ id: string; name: string }>,
  {
    config = { method: "oauth" },
    env = {},
  }: { config?: CloudflareAuthConfig; env?: Record<string, string> } = {},
) =>
  Effect.gen(function* () {
    yield* Layer.build(CloudflareAuth);
    const provider = yield* getAuthProvider<CloudflareAuthConfig, unknown>("Cloudflare");
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const stderr = new CaptureStream();
    const requested: Array<ReadonlyArray<string>> = [];
    const login = yield* provider.login("headless", config).pipe(
      Effect.provideService(FetchHttpClient.Fetch, deviceLoginFetch(accounts, requested)),
      // Stand in for the browser launcher so the test never opens one.
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => spawner.spawn(ChildProcess.make("true", []))),
      ),
      Effect.provide(Interaction.layerNonInteractive({ stderr, stdout: stderr, colors: false })),
      Effect.result,
    );
    return { login, output: stderr.text, requested };
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(AuthProvidersLive, CredentialsStoreLive).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)),
      ),
    ),
    withTempAlchemyHome,
    // The provider reads its environment through Config, so the test's
    // variables go in the ConfigProvider, never in process.env.
    (effect) =>
      Effect.flatMap(ConfigProvider.ConfigProvider, (ambient) =>
        effect.pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.orElse(ConfigProvider.fromUnknown(env), ambient),
          ),
        ),
      ),
  );

class CaptureStream extends PassThrough {
  text = "";
  constructor() {
    super();
    this.on("data", (chunk) => {
      this.text += chunk.toString();
    });
  }
}

it.live(
  "a first login without terminal input takes every scope and prints the device URL",
  () =>
    Effect.gen(function* () {
      const { login, output, requested } = yield* headlessLogin([one]);
      expect(requested).toEqual([[...ALL_SCOPE_IDS, "offline_access"]]);
      expect(Result.isSuccess(login)).toBe(true);
      expect(Result.isSuccess(login) && login.success).toMatchObject({
        method: "oauth",
        scopes: [...ALL_SCOPE_IDS],
        accountId: one.id,
        access: "new-access",
      });
      expect(output).toContain("Cloudflare OAuth scopes");
      expect(output).toContain(
        "https://dash.cloudflare.com/oauth2/device/verify?user_code=USER-CODE",
      );
    }),
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:auth"], exclusive: true },
);

it.live(
  "a login without terminal input picks the account CLOUDFLARE_ACCOUNT_ID names, or says to set it",
  () =>
    Effect.gen(function* () {
      const named = yield* headlessLogin([one, two], { env: { CLOUDFLARE_ACCOUNT_ID: two.id } });
      expect(Result.isSuccess(named.login) && named.login.success).toMatchObject({
        accountId: two.id,
      });

      const unnamed = yield* headlessLogin([one, two]);
      expect(Result.isFailure(unnamed.login) && unnamed.login.failure).toMatchObject({
        _tag: "AuthError",
        message: expect.stringContaining("Set CLOUDFLARE_ACCOUNT_ID"),
      });
    }),
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:auth"], exclusive: true },
);

it.live(
  "a re-login without terminal input asks for the scopes chosen before",
  () =>
    Effect.gen(function* () {
      const scopes = ["zone.read", "memberships.read"];
      const { login, requested } = yield* headlessLogin([one], {
        config: { ...expired, scopes },
      });
      expect(requested).toEqual([[...scopes, "offline_access"]]);
      expect(Result.isSuccess(login) && login.success).toMatchObject({
        scopes,
        access: "new-access",
      });
    }),
  { tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:auth"], exclusive: true },
);
