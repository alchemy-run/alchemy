import {
  artifactsRemoteUrl,
  artifactsSpellings,
  gitConfig,
  gitReadRequests,
  gitWriteRequests,
  headerEntries,
  makeArtifactsGitClient,
} from "@alchemy.run/cloudflare/Artifacts/internal/GitConfig";
import { expect, it } from "@alchemy.run/test";
import { fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import * as Retry from "@distilled.cloud/cloudflare/Retry";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

const unitTags = ["unit", "provider:cloudflare", "provider:cloudflare:artifacts", "local"];

interface CapturedApiCall {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

const makeClientWithMockApi = (options?: {
  readonly accountId?: string;
  readonly namespace?: string;
  readonly maxScope?: "read" | "write";
  readonly defaultTtlSeconds?: number;
  readonly createTokenResults?: ReadonlyArray<Record<string, unknown>>;
}) => {
  const captured: CapturedApiCall[] = [];
  let tokenCallIndex = 0;

  const mockHttp = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
    Effect.sync(() => {
      let body: unknown;
      if (request.body._tag === "Uint8Array") {
        body = JSON.parse(new TextDecoder().decode(request.body.body));
      } else if (HttpBody.isHttpBody(request.body) && request.body._tag === "Empty") {
        body = undefined;
      }
      captured.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body,
      });

      if (request.method === "POST" && request.url.endsWith("/tokens")) {
        const result = options?.createTokenResults?.[tokenCallIndex] ??
          options?.createTokenResults?.[0] ?? {
            id: `tok_${tokenCallIndex + 1}`,
            plaintext: `art_v2_secret_${tokenCallIndex + 1}`,
            scope: options?.maxScope ?? "read",
            expires_at: "2026-12-01T11:00:00.000Z",
          };
        tokenCallIndex++;
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            success: true,
            errors: [],
            messages: [],
            result,
          }),
        );
      }

      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          success: true,
          errors: [],
          messages: [],
          result: {},
        }),
      );
    }),
  );

  const client = makeArtifactsGitClient({
    run: (eff) =>
      eff.pipe(
        Retry.none,
        Effect.provide(fromApiToken({ apiToken: Redacted.make("parent-cf-token") })),
        Effect.provideService(HttpClient.HttpClient, mockHttp),
      ),
    accountId: Effect.succeed(options?.accountId ?? "acct_123"),
    namespace: options?.namespace ?? "default",
    maxScope: options?.maxScope ?? "read",
    defaultTtlSeconds: options?.defaultTtlSeconds ?? 3600,
  });

  return { client, captured };
};

it.effect(
  "artifactsRemoteUrl, artifactsSpellings, and gitConfig preserve existing config entries",
  () =>
    Effect.sync(() => {
      const url = artifactsRemoteUrl("acct123", "team space", "my.repo");
      expect(url).toBe("https://acct123.artifacts.cloudflare.net/git/team%20space/my.repo.git");

      const spellings = artifactsSpellings(url);
      expect(spellings.web).toBe(
        "https://acct123.artifacts.cloudflare.net/git/team%20space/my.repo",
      );
      expect(spellings.all).toEqual([
        "https://acct123.artifacts.cloudflare.net/git/team%20space/my.repo",
        "https://acct123.artifacts.cloudflare.net/git/team%20space/my.repo.git",
      ]);

      const merged = gitConfig(
        [
          [`url.https://gw.example/~proxy/repo.insteadOf`, spellings.web],
          ...headerEntries("https://gw.example/~proxy/repo", { Authorization: "Bearer tok" }),
        ],
        {
          EXISTING: "yes",
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "user.name",
          GIT_CONFIG_VALUE_0: "Agent",
        },
      );

      expect(merged.EXISTING).toBe("yes");
      expect(merged.GIT_CONFIG_COUNT).toBe("3");
      expect(merged.GIT_CONFIG_KEY_0).toBe("user.name");
      expect(merged.GIT_CONFIG_VALUE_0).toBe("Agent");
      expect(merged.GIT_CONFIG_KEY_1).toBe("url.https://gw.example/~proxy/repo.insteadOf");
      expect(merged.GIT_CONFIG_VALUE_1).toBe(spellings.web);
      expect(merged.GIT_CONFIG_KEY_2).toBe("http.https://gw.example/~proxy/repo.extraHeader");
      expect(merged.GIT_CONFIG_VALUE_2).toBe("Authorization: Bearer tok");
      expect(merged.GIT_TERMINAL_PROMPT).toBe("0");

      // Invalid pre-existing GIT_CONFIG_COUNT falls back to 0 rather than NaN.
      const invalidBase = gitConfig([["core.autocrlf", "false"]], { GIT_CONFIG_COUNT: "bad" });
      expect(invalidBase.GIT_CONFIG_COUNT).toBe("1");
      expect(invalidBase.GIT_CONFIG_KEY_0).toBe("core.autocrlf");
    }),
  { tags: unitTags },
);

it.live(
  "git CLI parses generated GIT_CONFIG_* extraHeader and insteadOf entries",
  () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const remote = "https://acct123.artifacts.cloudflare.net/git/default/app.git";
      const proxyUrl = "https://gateway.example/~proxy/git-app";
      const env = gitConfig([
        ...artifactsSpellings(remote).all.map((w) => [`url.${proxyUrl}.insteadOf`, w] as const),
        ...headerEntries(proxyUrl, { Authorization: "Bearer secret-token" }),
      ]);

      const output = yield* spawner.string(
        ChildProcess.make("git", ["config", "--list", "--show-origin"], {
          env: {
            ...env,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_SYSTEM: "/dev/null",
          },
          extendEnv: false,
        }),
      );

      expect(output).toContain(
        `url.${proxyUrl}.insteadof=https://acct123.artifacts.cloudflare.net/git/default/app.git`,
      );
      expect(output).toContain(`http.${proxyUrl}.extraheader=Authorization: Bearer secret-token`);
    }).pipe(Effect.provide(NodeServices.layer)),
  { tags: unitTags },
);

it.effect(
  "gitReadRequests and gitWriteRequests filter smart HTTP services strictly",
  () =>
    Effect.sync(() => {
      expect(
        gitReadRequests({ method: "GET", path: "info/refs", search: "?service=git-upload-pack" }),
      ).toBe(true);
      expect(gitReadRequests({ method: "POST", path: "git-upload-pack", search: "" })).toBe(true);
      expect(
        gitReadRequests({ method: "GET", path: "info/refs", search: "?service=git-receive-pack" }),
      ).toBe(false);
      expect(gitReadRequests({ method: "POST", path: "git-receive-pack", search: "" })).toBe(false);
      expect(gitReadRequests({ method: "GET", path: "tokens", search: "" })).toBe(false);

      expect(
        gitWriteRequests({ method: "GET", path: "info/refs", search: "?service=git-upload-pack" }),
      ).toBe(true);
      expect(
        gitWriteRequests({
          method: "GET",
          path: "info/refs",
          search: "?service=git-receive-pack",
        }),
      ).toBe(true);
      expect(gitWriteRequests({ method: "POST", path: "git-upload-pack", search: "" })).toBe(true);
      expect(gitWriteRequests({ method: "POST", path: "git-receive-pack", search: "" })).toBe(true);
      expect(gitWriteRequests({ method: "DELETE", path: "repos/app", search: "" })).toBe(false);
    }),
  { tags: unitTags },
);

it.effect(
  "makeArtifactsGitClient mints redacted tokens, builds git remote env, revokes tokens, and computes fallback expiry",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-01T10:00:00.000Z"));
      const { client, captured } = makeClientWithMockApi({
        accountId: "acct_abc",
        namespace: "plana",
        maxScope: "write",
        createTokenResults: [
          {
            id: "tok_99",
            plaintext: "art_v2_route_deadbeef?expires=1796122800",
            scope: "write",
            // omit expires_at to verify fallback RFC-3339 computation
          },
        ],
      });

      const minted = yield* client.mintToken("detaljplan-repo", { scope: "write", ttl: 1800 });
      expect(minted.id).toBe("tok_99");
      expect(Redacted.isRedacted(minted.plaintext)).toBe(true);
      expect(Redacted.value(minted.plaintext)).toBe("art_v2_route_deadbeef?expires=1796122800");
      expect(minted.scope).toBe("write");
      expect(minted.expiresAt).toBe("2026-12-01T10:30:00.000Z");
      expect(minted.remoteUrl).toBe(
        "https://acct_abc.artifacts.cloudflare.net/git/plana/detaljplan-repo.git",
      );

      expect(captured).toHaveLength(1);
      expect(captured[0]!.method).toBe("POST");
      expect(captured[0]!.url).toBe(
        "https://api.cloudflare.com/client/v4/accounts/acct_abc/artifacts/namespaces/plana/tokens",
      );
      expect(captured[0]!.authorization).toBe("Bearer parent-cf-token");
      expect(captured[0]!.body).toEqual({
        repo: "detaljplan-repo",
        scope: "write",
        ttl: 1800,
      });

      const remote = yield* client.remote("detaljplan-repo", { scope: "read", ttl: 600 });
      expect(remote.url).toBe(
        "https://acct_abc.artifacts.cloudflare.net/git/plana/detaljplan-repo.git",
      );
      expect(remote.env.GIT_CONFIG_COUNT).toBe("1");
      expect(remote.env.GIT_CONFIG_KEY_0).toBe(`http.${remote.url}.extraHeader`);
      expect(remote.env.GIT_CONFIG_VALUE_0).toBe(
        "Authorization: Bearer art_v2_route_deadbeef?expires=1796122800",
      );
      expect(remote.env.GIT_TERMINAL_PROMPT).toBe("0");

      yield* client.revokeToken("tok_99");
      expect(captured).toHaveLength(3);
      expect(captured[2]!.method).toBe("DELETE");
      expect(captured[2]!.url).toBe(
        "https://api.cloudflare.com/client/v4/accounts/acct_abc/artifacts/namespaces/plana/tokens/tok_99",
      );
    }),
  { tags: unitTags },
);

it.effect(
  "makeArtifactsGitClient rejects invalid TTLs, invalid names, and write escalation before calling API",
  () =>
    Effect.gen(function* () {
      const { client, captured } = makeClientWithMockApi({ maxScope: "read" });

      const lowTtl = yield* Effect.result(client.mintToken("repo", { ttl: 59 }));
      expect(Result.isFailure(lowTtl)).toBe(true);
      if (Result.isFailure(lowTtl)) {
        expect(lowTtl.failure._tag).toBe("Cloudflare.Artifacts.InvalidGitTokenTtl");
      }

      const highTtl = yield* Effect.result(client.mintToken("repo", { ttl: 31_536_001 }));
      expect(Result.isFailure(highTtl)).toBe(true);
      if (Result.isFailure(highTtl)) {
        expect(highTtl.failure._tag).toBe("Cloudflare.Artifacts.InvalidGitTokenTtl");
      }

      const floatTtl = yield* Effect.result(client.mintToken("repo", { ttl: 120.5 }));
      expect(Result.isFailure(floatTtl)).toBe(true);
      if (Result.isFailure(floatTtl)) {
        expect(floatTtl.failure._tag).toBe("Cloudflare.Artifacts.InvalidGitTokenTtl");
      }

      for (const badRepo of ["", "../escape", "nested/repo", "space repo", "query?repo"]) {
        const res = yield* Effect.result(client.mintToken(badRepo));
        expect(Result.isFailure(res)).toBe(true);
        if (Result.isFailure(res)) {
          expect(res.failure._tag).toBe("Cloudflare.Artifacts.InvalidGitRequest");
        }
      }

      const escalated = yield* Effect.result(client.mintToken("repo", { scope: "write" }));
      expect(Result.isFailure(escalated)).toBe(true);
      if (Result.isFailure(escalated)) {
        expect(escalated.failure._tag).toBe("Cloudflare.Artifacts.InvalidGitRequest");
      }

      const badToken = yield* Effect.result(client.revokeToken("tok/bad"));
      expect(Result.isFailure(badToken)).toBe(true);
      if (Result.isFailure(badToken)) {
        expect(badToken.failure._tag).toBe("Cloudflare.Artifacts.InvalidGitRequest");
      }

      expect(captured).toHaveLength(0);
    }),
  { tags: unitTags },
);

it.effect(
  "makeCachedUpstream reuses token before refresh margin and mints a fresh token near expiry",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-01T10:00:00.000Z"));
      const { client, captured } = makeClientWithMockApi({
        maxScope: "write",
        createTokenResults: [
          {
            id: "tok_1",
            plaintext: "art_v2_first",
            scope: "write",
            expires_at: "2026-12-01T11:00:00.000Z",
          },
          {
            id: "tok_2",
            plaintext: "art_v2_second",
            scope: "write",
            expires_at: "2026-12-01T12:00:00.000Z",
          },
        ],
      });

      const upstream = yield* client.makeCachedUpstream("workspace", {
        allow: gitWriteRequests,
        scope: "write",
        ttl: 3600,
      });

      const first = yield* upstream;
      expect(first.headers.Authorization).toBe("Bearer art_v2_first");
      expect(first.allow).toBe(gitWriteRequests);
      expect(captured).toHaveLength(1);

      // Advance 50 minutes (still well before the 60s refresh margin).
      yield* TestClock.adjust("50 minutes");
      const cached = yield* upstream;
      expect(cached.headers.Authorization).toBe("Bearer art_v2_first");
      expect(captured).toHaveLength(1);

      // Advance 9 minutes + 5 seconds -> 55 seconds left (< 60s margin): refresh.
      yield* TestClock.adjust("9 minutes");
      yield* TestClock.adjust("5 seconds");
      const refreshed = yield* upstream;
      expect(refreshed.headers.Authorization).toBe("Bearer art_v2_second");
      expect(captured).toHaveLength(2);
    }),
  { tags: unitTags },
);
