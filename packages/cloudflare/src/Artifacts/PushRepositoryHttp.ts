import { fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import * as artifacts from "@distilled.cloud/cloudflare/unstable/artifacts";
import * as Gateway from "alchemy/Gateway";
import { SandboxGrantTypeId } from "alchemy/Sandbox";
import { Self } from "alchemy/Self";
import {
  gitConfig,
  gitHeaderEntries,
  gitInsteadOfEntries,
  isGitRequest,
  type GitRemote,
} from "alchemy/Util/GitRemote";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { PushRepository } from "./PushRepository.ts";
import type { Repository } from "./Repository.ts";

/** A binding was asked to give a sandbox its credential with no gateway to keep it in. */
export class SandboxNeedsGateway extends Data.TaggedError("SandboxNeedsGateway")<{
  readonly binding: string;
  readonly message: string;
}> {}

/** How long a repository token works, in seconds. */
const TOKEN_TTL = 60 * 60;
/** A held token with less time left than this is not handed out again. */
const MIN_REMAINING_MS = 15 * 60 * 1000;

/**
 * The implementation of {@link PushRepository} over the Cloudflare API. Works
 * on any host. The deploy creates one account API token for the host, granted
 * `Artifacts Write`; the host uses it to mint the short-lived token of each
 * repository. Artifacts grants no narrower permission than the account, and
 * accepts no federated identity.
 *
 * ### Provide the layer
 * **Example:** In a sandbox with a gateway
 * ```typescript
 * Effect.gen(function* () {
 *   const repo = yield* Cloudflare.Artifacts.PushRepository(MyRepo);
 *   // ...
 * }).pipe(
 *   Effect.provide(
 *     Cloudflare.Artifacts.PushRepositoryHttp.pipe(
 *       Layer.provide(Cloudflare.Workers.SandboxGateway),
 *     ),
 *   ),
 * )
 * ```
 *
 * @layer
 * @product Artifacts
 * @category Developer Platform
 * @provides Cloudflare.Artifacts.PushRepository
 */
export const PushRepositoryHttp = Layer.effect(
  PushRepository,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const self = yield* Self;
    return Effect.fn("Cloudflare.Artifacts.PushRepository")(function* (repo: Repository) {
      const apiToken = yield* Token(`${self.LogicalId}ArtifactsToken`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        yield* apiToken.bind`Artifacts(Write)`({
          policies: [
            {
              effect: "allow",
              permissionGroups: ["Artifacts Write"],
              resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
            },
          ],
        });
      }
      const apiTokenValue = yield* apiToken.value;
      const accountId = yield* repo.accountId;
      const namespace = yield* repo.namespace;
      const repoName = yield* repo.repoName;
      const remoteUrl = yield* repo.remote;

      // One token serves many commands, and behind a gateway each of git's
      // requests reads it. Two readers that both find none mint one each,
      // which is harmless.
      const held = yield* Ref.make<
        { readonly secret: Redacted.Redacted<string>; readonly expiresAt: number } | undefined
      >(undefined);
      const gitToken = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* Ref.get(held);
        if (current !== undefined && current.expiresAt - now > MIN_REMAINING_MS) {
          return current.secret;
        }
        const minted = yield* artifacts
          .createNamespaceToken({
            accountId: yield* accountId,
            namespace: yield* namespace,
            repo: yield* repoName,
            scope: "write",
            ttl: TOKEN_TTL,
          })
          .pipe(
            Effect.provide(
              fromApiToken({ apiToken: yield* apiTokenValue }).pipe(
                Layer.provideMerge(FetchHttpClient.layer),
              ),
            ),
          );
        yield* Ref.set(held, { secret: minted.plaintext, expiresAt: now + TOKEN_TTL * 1000 });
        return minted.plaintext;
      });

      const upstream = Effect.all([remoteUrl, gitToken]).pipe(
        Effect.map(([url, secret]) => ({
          url: url.replace(/\/+$/, ""),
          headers: { authorization: `Bearer ${Redacted.value(secret)}` },
        })),
      );
      const mention = Effect.map(remoteUrl, (url) => `\`git push ${url}\``);
      // What only a gateway runs is behind this one check, which every other
      // bundle folds to `false` and drops.
      if (globalThis.__ALCHEMY_GATEWAY__) {
        const origin = yield* Gateway.proxy(
          `Cloudflare.Artifacts.PushRepository(${repo.LogicalId})`,
          // The gateway forwards git's own requests for the repository, and nothing else.
          Effect.map(upstream, (origin) => ({ ...origin, allow: isGitRequest })),
        );
        return {
          remote: Effect.map(origin, ({ url, headers }): GitRemote => ({
            url,
            env: gitConfig(gitHeaderEntries(url, headers)),
          })),
          [SandboxGrantTypeId]: {
            mention,
            // git reaches the repository by its own URL, with or without `.git`.
            sandbox: (env: Readonly<Record<string, string>>) =>
              Effect.all([origin, remoteUrl]).pipe(
                Effect.map(([{ url, headers }, written]) => ({
                  env: gitConfig(
                    [
                      ...gitInsteadOfEntries(url, [written.replace(/\.git$/, ""), written]),
                      ...gitHeaderEntries(url, headers),
                    ],
                    env,
                  ),
                })),
                Effect.orDie,
              ),
          },
        };
      }
      return {
        remote: Effect.map(upstream, ({ url, headers }): GitRemote => ({
          url,
          env: gitConfig(gitHeaderEntries(url, headers)),
        })),
        [SandboxGrantTypeId]: {
          mention,
          // Here the remote's credential is the repository token itself.
          sandbox: () =>
            Effect.die(
              new SandboxNeedsGateway({
                binding: "Cloudflare.Artifacts.PushRepository",
                message:
                  "Cloudflare.Artifacts.PushRepository gives a sandbox its repository only through a gateway: provide a SandboxGateway Layer beneath Cloudflare.Artifacts.PushRepositoryHttp.",
              }),
            ),
        },
      };
    });
  }),
);
