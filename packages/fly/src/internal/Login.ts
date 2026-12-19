/**
 * What the Fly auth provider needs to set a profile up with as little from
 * the user as possible: sign in through the browser the way `fly auth login`
 * does, list the user's organizations, create an org-scoped token, and mint a
 * Sprites token from it (the Sprites API rejects a Fly token, but mints its
 * own for one, the way `fly tokens create sprites` does).
 */
import * as crypto from "node:crypto";
import * as http from "node:http";
import { Query } from "@distilled.cloud/core/query";
import { credentials, normalizeApiBaseUrl } from "@distilled.cloud/fly-io";
import { Fly, GraphQLLive } from "@distilled.cloud/fly-io/GraphQL";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export class FlyLoginError extends Data.TaggedError("Fly.LoginError")<{
  message: string;
  cause?: unknown;
}> {}

/** Where `fly auth login` starts and redeems its browser sessions. */
const FLY_WEB_API = "https://api.fly.io";

/** The Sprites API, which mints Sprites tokens for a Fly token. */
const SPRITES_API = "https://api.sprites.dev";

/** The token profile `fly tokens create org` uses: manage one organization. */
const ORG_TOKEN_PROFILE = "deploy_organization";

const fail = (message: string) => (cause?: unknown) => new FlyLoginError({ message, cause });

/** A token written as `FlyV1 fm2_…` keeps its scheme; the header adds it. */
const bareToken = (token: Redacted.Redacted<string>) =>
  Redacted.value(token)
    .trim()
    .replace(/^(?:FlyV1|Bearer)\s+/i, "");

const flyApi = (token: Redacted.Redacted<string>, apiBaseUrl?: string) =>
  Layer.mergeAll(
    credentials({ apiKey: token.pipe(bareToken, Redacted.make), apiBaseUrl }),
    FetchHttpClient.layer,
  );

const graphql = (token: Redacted.Redacted<string>) =>
  Layer.provideMerge(GraphQLLive, flyApi(token));

// -- browser sign-in ----------------------------------------------------------

const CliSession = Schema.Struct({
  id: Schema.String,
  auth_url: Schema.String.pipe(Schema.NullOr, Schema.optional),
  access_token: Schema.String.pipe(Schema.NullOr, Schema.optional),
  pkce: Schema.Boolean.pipe(Schema.NullOr, Schema.optional),
});

const postJson = (url: string, body: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
    );
    const json = yield* response.json;
    return { status: response.status, json };
  }).pipe(Effect.provide(FetchHttpClient.layer));

const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** A browser sign-in started with Fly, waiting for its code. */
export interface BrowserSession {
  /** The page the user approves the sign-in on. */
  readonly url: string;
  /** The code the browser hands back to the loopback listener. */
  readonly code: Effect.Effect<string>;
  /** Exchange a code (from the listener or pasted) for the user's token. */
  readonly redeem: (code: string) => Effect.Effect<Redacted.Redacted<string>, FlyLoginError>;
}

/**
 * Start a `fly auth login` browser session: a loopback listener receives the
 * approval code (PKCE), and a pasted code works too. The listener closes with
 * the scope.
 */
export const startBrowserSession = Effect.fn(function* (name: string) {
  const verifier = yield* Effect.sync(() => base64Url(crypto.randomBytes(32)));
  const state = yield* Effect.sync(() => base64Url(crypto.randomBytes(16)));
  const challenge = yield* Effect.sync(() =>
    base64Url(crypto.createHash("sha256").update(verifier).digest()),
  );
  const received = yield* Deferred.make<string>();

  const port = yield* Effect.acquireRelease(
    Effect.callback<{ server: http.Server; port: number }, FlyLoginError>((resume) => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        // Fly's approval page posts the code with a cross-origin fetch.
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Private-Network", "true");
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }
        const code = url.searchParams.get("code");
        if (url.pathname !== "/callback" || url.searchParams.get("state") !== state || !code) {
          res.writeHead(400);
          res.end("invalid callback");
          return;
        }
        Deferred.doneUnsafe(received, Effect.succeed(code));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          "<html><body><p>Signed in to Fly.io. You can close this tab and return to your terminal.</p></body></html>",
        );
      });
      server.on("error", (cause) =>
        resume(Effect.fail(fail("Could not start the sign-in listener")(cause))),
      );
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(
          typeof address === "object" && address !== null
            ? Effect.succeed({ server, port: address.port })
            : Effect.fail(fail("The sign-in listener has no port")()),
        );
      });
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.close();
        server.closeAllConnections();
      }),
  ).pipe(Effect.map(({ port }) => port));

  const started = yield* postJson(`${FLY_WEB_API}/api/v1/cli_sessions`, {
    name,
    signup: false,
    target: "auth",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    redirect_port: port,
  }).pipe(Effect.mapError(fail("Could not start a Fly.io sign-in")));
  const session = yield* Schema.decodeUnknownEffect(CliSession)(started.json).pipe(
    Effect.mapError(fail("Fly.io returned an unexpected sign-in session")),
  );
  if (started.status !== 201 || !session.auth_url || session.pkce !== true) {
    return yield* new FlyLoginError({ message: "Fly.io did not start a browser sign-in." });
  }

  const redeem = (code: string) =>
    postJson(`${FLY_WEB_API}/api/v1/cli_sessions/${encodeURIComponent(session.id)}/redeem`, {
      code: code.trim(),
      code_verifier: verifier,
    }).pipe(
      Effect.mapError(fail("Could not finish the Fly.io sign-in")),
      Effect.flatMap(({ status, json }) =>
        status === 200
          ? Schema.decodeUnknownEffect(CliSession)(json).pipe(
              Effect.mapError(fail("Fly.io returned an unexpected sign-in result")),
            )
          : Effect.fail(
              new FlyLoginError({
                message:
                  status === 404
                    ? "The Fly.io sign-in expired. Start it again."
                    : "Fly.io rejected that sign-in code.",
              }),
            ),
      ),
      Effect.flatMap((redeemed) =>
        redeemed.access_token
          ? Effect.succeed(Redacted.make(redeemed.access_token))
          : Effect.fail(new FlyLoginError({ message: "Fly.io returned no token." })),
      ),
    );

  return {
    url: session.auth_url,
    code: Deferred.await(received),
    redeem,
  } satisfies BrowserSession;
});

// -- organizations and tokens --------------------------------------------------

export interface FlyOrganization {
  readonly id: string;
  /** The slug Fly APIs take; `personal` for a personal org's alias. */
  readonly slug: string;
  /** The org's real slug, which the Sprites API takes. */
  readonly rawSlug: string;
  readonly name: string;
}

/** The organization an org-scoped token belongs to, or `undefined` for a user token. */
export const tokenOrganization = (token: Redacted.Redacted<string>, apiBaseUrl?: string) =>
  machines.getCurrentToken({}).pipe(
    Effect.map((info) => info.tokens?.[0]?.org_slug || undefined),
    // A user token has no org of its own; anything else is a bad token,
    // which listing the user's organizations reports next.
    Effect.orElseSucceed(() => undefined),
    Effect.provide(flyApi(token, normalizeApiBaseUrl(apiBaseUrl))),
  );

/** Every organization the token can see. */
export const listOrganizations = (token: Redacted.Redacted<string>) =>
  Query.items(
    Fly.organizations({ first: 50 }).pipe(
      Query.map((org) => ({ id: org.id, slug: org.slug, rawSlug: org.rawSlug, name: org.name })),
    ),
  ).pipe(
    Stream.runCollect,
    Effect.map((orgs): ReadonlyArray<FlyOrganization> => [...orgs]),
    Effect.mapError(fail("Could not list your Fly.io organizations. Check the token.")),
    Effect.provide(graphql(token)),
  );

/** One organization by slug, with the id and real slug token minting needs. */
export const getOrganization = (token: Redacted.Redacted<string>, slug: string) =>
  Query.fn(() =>
    Fly.organization({ slug }).pipe(
      Query.map((org) => ({ id: org.id, slug: org.slug, rawSlug: org.rawSlug, name: org.name })),
    ),
  )().pipe(
    Effect.mapError(fail(`Could not read the Fly.io organization '${slug}'.`)),
    Effect.flatMap((org) =>
      org
        ? Effect.succeed(org as FlyOrganization)
        : Effect.fail(new FlyLoginError({ message: `No Fly.io organization '${slug}'.` })),
    ),
    Effect.provide(graphql(token)),
  );

/**
 * Create a token that manages one organization, as `fly tokens create org`
 * does. Alchemy reads its organization from the token, so a profile stores
 * this rather than the user's sign-in token.
 */
export const createOrgToken = (
  token: Redacted.Redacted<string>,
  org: FlyOrganization,
  name: string,
) =>
  Query.fn(() => ({
    tokenHeader: Fly.createLimitedAccessToken({
      input: { name, organizationId: org.id, profile: ORG_TOKEN_PROFILE, expiry: "" },
    }).limitedAccessToken.tokenHeader,
  }))().pipe(
    Effect.mapError(fail(`Could not create a Fly.io token for '${org.slug}'.`)),
    Effect.flatMap((created) =>
      created?.tokenHeader
        ? Effect.succeed(created.tokenHeader)
        : Effect.fail(new FlyLoginError({ message: "Fly.io returned no organization token." })),
    ),
    Effect.provide(graphql(token)),
  );

const MintedSpritesToken = Schema.Struct({ token: Schema.String });

const SpritesError = Schema.Struct({
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const spritesTokens = (orgSlug: string) =>
  `${SPRITES_API}/v1/organizations/${encodeURIComponent(orgSlug)}/tokens`;

/** Revoke a Sprites token minted in `orgSlug`. One already gone counts as revoked. */
export const revokeSpritesToken = (
  flyToken: Redacted.Redacted<string>,
  orgSlug: string,
  token: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.delete(spritesTokens(orgSlug)).pipe(
        HttpClientRequest.setHeader("Authorization", `FlyV1 ${bareToken(flyToken)}`),
        HttpClientRequest.bodyJsonUnsafe({ token: Redacted.value(token) }),
      ),
    );
    if (response.status !== 200 && response.status !== 204 && response.status !== 404) {
      return yield* new FlyLoginError({
        message: `Sprites refused to revoke the token (${response.status}).`,
      });
    }
  }).pipe(
    Effect.catchIf(
      (e): e is Exclude<typeof e, FlyLoginError> => e._tag !== "Fly.LoginError",
      (cause) => cause.pipe(fail("Could not revoke the Sprites token."), Effect.fail),
    ),
    Effect.provide(FetchHttpClient.layer),
  );

/**
 * Exchange a Fly token for a Sprites token in `orgSlug` (the org's real slug),
 * listed in the organization's Sprites tokens as `description`.
 */
export const mintSpritesToken = (
  flyToken: Redacted.Redacted<string>,
  orgSlug: string,
  description: string,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(spritesTokens(orgSlug)).pipe(
        HttpClientRequest.setHeader("Authorization", `FlyV1 ${bareToken(flyToken)}`),
        HttpClientRequest.bodyJsonUnsafe({ description }),
      ),
    );
    const json = yield* response.json;
    if (response.status !== 200 && response.status !== 201) {
      const detail = Schema.decodeUnknownOption(SpritesError)(json).pipe(
        Option.flatMap(({ message, error }) => Option.fromNullishOr(message ?? error)),
        Option.getOrElse(() => ""),
      );
      return yield* new FlyLoginError({
        message: `Sprites refused to create a token for '${orgSlug}' (${response.status})${detail ? `: ${detail}` : ""}.`,
      });
    }
    const minted = yield* Schema.decodeUnknownEffect(MintedSpritesToken)(json);
    return Redacted.make(minted.token);
  }).pipe(
    Effect.catchIf(
      (e): e is Exclude<typeof e, FlyLoginError> => e._tag !== "Fly.LoginError",
      (cause) =>
        cause.pipe(fail(`Could not create a Sprites token for '${orgSlug}'.`), Effect.fail),
    ),
    Effect.provide(FetchHttpClient.layer),
  );
