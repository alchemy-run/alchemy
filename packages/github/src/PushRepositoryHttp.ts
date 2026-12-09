import * as Gateway from "alchemy/Gateway";
import { SandboxGrantTypeId } from "alchemy/Sandbox";
import { Self } from "alchemy/Self";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { PersonalAccessToken } from "./PersonalAccessToken.ts";
import { PushRepository, type GitRemote } from "./PushRepository.ts";
import type { Repository } from "./Repository.ts";

/** A binding was asked to give a sandbox its credential with no gateway to keep it in. */
export class SandboxNeedsGateway extends Data.TaggedError("SandboxNeedsGateway")<{
  readonly binding: string;
  readonly message: string;
}> {}

/**
 * `env` with the entries added to git's configuration. git reads it from
 * numbered variables (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`,
 * `GIT_CONFIG_VALUE_n`), so entries already there keep their numbers and
 * these follow them. A key may repeat.
 */
const gitConfig = (
  entries: ReadonlyArray<readonly [key: string, value: string]>,
  env: Readonly<Record<string, string>> = {},
) => {
  const count = Number(env.GIT_CONFIG_COUNT ?? 0);
  return {
    ...env,
    GIT_CONFIG_COUNT: String(count + entries.length),
    ...Object.fromEntries(
      entries.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${count + index}`, key],
        [`GIT_CONFIG_VALUE_${count + index}`, value],
      ]),
    ),
    // Never fall back to asking for a password.
    GIT_TERMINAL_PROMPT: "0",
  };
};

/** The entries that send `headers` to `url` only. */
const headerEntries = (url: string, headers: Readonly<Record<string, string>>) =>
  Object.entries(headers).map(
    ([name, value]) => [`http.${url}.extraHeader`, `${name}: ${value}`] as const,
  );

/** The ways a repository's URL is written: with and without `.git`, over HTTPS and SSH. */
const spellings = (cloneUrl: string) => {
  const { host, pathname } = new URL(cloneUrl);
  const path = pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return {
    web: `https://${host}/${path}`,
    all: [
      `https://${host}/${path}`,
      `https://${host}/${path}.git`,
      `git@${host}:${path}`,
      `git@${host}:${path}.git`,
      `ssh://git@${host}/${path}`,
      `ssh://git@${host}/${path}.git`,
    ],
  };
};

/** git's smart HTTP protocol: what a clone, a fetch and a push send. */
const gitRequests = (request: {
  readonly method: string;
  readonly path: string;
  readonly search: string;
}) => {
  const service = new URLSearchParams(request.search).get("service");
  return request.method === "GET"
    ? request.path === "info/refs" &&
        (service === "git-upload-pack" || service === "git-receive-pack")
    : request.method === "POST" &&
        (request.path === "git-upload-pack" || request.path === "git-receive-pack");
};

/**
 * The token-backed implementation of {@link PushRepository}. Works on any
 * host: the host's `GitHub.PersonalAccessToken` authenticates git over HTTPS.
 *
 * ### Provide the layer
 * **Example:** In a sandbox with a gateway
 * ```typescript
 * Effect.gen(function* () {
 *   const repo = yield* GitHub.PushRepository(MyRepo);
 *   // ...
 * }).pipe(
 *   Effect.provide(
 *     GitHub.PushRepositoryHttp.pipe(Layer.provide(Cloudflare.Workers.SandboxGateway)),
 *   ),
 * )
 * ```
 *
 * @layer
 * @product Repository
 * @provides GitHub.PushRepository
 */
export const PushRepositoryHttp = Layer.effect(
  PushRepository,
  Effect.gen(function* () {
    const Token = yield* PersonalAccessToken;
    const self = yield* Self;
    return Effect.fn("GitHub.PushRepository")(function* (repo: Repository) {
      const token = yield* (yield* Token(`${self.LogicalId}GitHubToken`)).value;
      const cloneUrl = yield* repo.cloneUrl;
      const upstream = Effect.all([cloneUrl, token]).pipe(
        Effect.map(([url, secret]) => ({
          url: url.replace(/\/+$/, ""),
          headers: {
            // GitHub's git endpoints take a token as a basic-auth password.
            authorization: `Basic ${Base64.encode(`x-access-token:${Redacted.value(secret)}`)}`,
          },
        })),
      );
      const mention = Effect.map(cloneUrl, (url) => `\`git push ${spellings(url).web}\``);
      // What only a gateway runs is behind this one check, which every other
      // bundle folds to `false` and drops.
      if (globalThis.__ALCHEMY_GATEWAY__) {
        const origin = yield* Gateway.proxy(
          `GitHub.PushRepository(${repo.LogicalId})`,
          // The gateway forwards git's own requests for the repository, and nothing else.
          Effect.map(upstream, (origin) => ({ ...origin, allow: gitRequests })),
        );
        return {
          remote: Effect.map(origin, ({ url, headers }): GitRemote => ({
            url,
            env: gitConfig(headerEntries(url, headers)),
          })),
          [SandboxGrantTypeId]: {
            mention,
            // git reaches the repository by the URL anyone would write for it.
            sandbox: (env: Readonly<Record<string, string>>) =>
              Effect.map(Effect.all([origin, cloneUrl]), ([{ url, headers }, cloned]) => ({
                env: gitConfig(
                  [
                    ...spellings(cloned).all.map(
                      (written) => [`url.${url}.insteadOf`, written] as const,
                    ),
                    ...headerEntries(url, headers),
                  ],
                  env,
                ),
              })),
          },
        };
      }
      return {
        remote: Effect.map(upstream, ({ url, headers }): GitRemote => ({
          url,
          env: gitConfig(headerEntries(url, headers)),
        })),
        [SandboxGrantTypeId]: {
          mention,
          // Here the remote's credential is the GitHub token itself.
          sandbox: () =>
            Effect.die(
              new SandboxNeedsGateway({
                binding: "GitHub.PushRepository",
                message:
                  "GitHub.PushRepository gives a sandbox its repository only through a gateway: provide a SandboxGateway Layer beneath GitHub.PushRepositoryHttp.",
              }),
            ),
        },
      };
    });
  }),
);
