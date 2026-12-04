import { createServer, type Server } from "node:http";
import { expect, it } from "@alchemy.run/test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Redacted from "effect/Redacted";
import { AuthError } from "@/Auth/AuthProvider.ts";
import { detectOidcToken } from "@/Auth/OidcToken.ts";

interface Answer {
  readonly status: number;
  readonly body?: unknown;
}

/**
 * A stand-in for GitHub's token endpoint that gives `answers` in order,
 * repeating the last one, and counts the requests it served.
 */
const tokenEndpoint = (answers: ReadonlyArray<Answer>) =>
  Effect.acquireRelease(
    Effect.callback<{ server: Server; requests: () => number }>((resume) => {
      let requests = 0;
      const server = createServer((_, response) => {
        const answer = answers[Math.min(requests, answers.length - 1)]!;
        requests++;
        response.writeHead(answer.status, { "Content-Type": "application/json" });
        response.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
      });
      server.listen(0, "127.0.0.1", () =>
        resume(Effect.succeed({ server, requests: () => requests })),
      );
    }),
    ({ server }) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
  );

const detectOnGitHubActions = (server: Server) => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return detectOidcToken({
    token: "TEST_OIDC_TOKEN",
    audience: "TEST_OIDC_AUDIENCE",
  }).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        GITHUB_ACTIONS: "true",
        ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${port}/token`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      }),
    ),
  );
};

it.live(
  "retries GitHub Actions' token request through a transient failure",
  () =>
    Effect.gen(function* () {
      const endpoint = yield* tokenEndpoint([
        { status: 503 },
        { status: 200, body: { value: "github-jwt" } },
      ]);
      const found = yield* detectOnGitHubActions(endpoint.server);
      expect(found?.platform).toBe("github-actions");
      expect(found && Redacted.value(found.token)).toBe("github-jwt");
      expect(endpoint.requests()).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  { tags: ["unit"] },
);

it.live(
  "fails, rather than finding no token, when GitHub Actions' token request keeps failing",
  () =>
    Effect.gen(function* () {
      const endpoint = yield* tokenEndpoint([{ status: 503 }]);
      const error = yield* detectOnGitHubActions(endpoint.server).pipe(Effect.flip);
      expect(error).toBeInstanceOf(AuthError);
      expect(error.message).toContain("503");
      expect(endpoint.requests()).toBe(4);
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  { tags: ["unit"] },
);

it.live(
  "does not retry a refused GitHub Actions token request",
  () =>
    Effect.gen(function* () {
      const endpoint = yield* tokenEndpoint([{ status: 403 }]);
      const error = yield* detectOnGitHubActions(endpoint.server).pipe(Effect.flip);
      expect(error).toBeInstanceOf(AuthError);
      expect(error.message).toContain("403");
      expect(endpoint.requests()).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  { tags: ["unit"] },
);
