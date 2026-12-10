import { createHash } from "node:crypto";
import * as Repos from "@distilled.cloud/github/repos";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { gitHubBaseUrlChanged, withBaseUrl } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

export interface DeployKeyProps {
  /**
   * Repository owner (user or organization).
   */
  owner: string;

  /**
   * Repository name.
   */
  repository: string;

  /**
   * A name for the key, shown in the repository's settings.
   */
  title: string;

  /**
   * The SSH public key, in OpenSSH format (e.g. `ssh-ed25519 AAAA... comment`).
   * GitHub stores it without the trailing comment, and allows one use per
   * key across all of GitHub.
   */
  key: string;

  /**
   * Whether the key can only read the repository. A key with write access
   * can push, with the same rights as an admin collaborator.
   * @default true
   */
  readOnly?: boolean;

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource.
   */
  baseUrl?: string;
}

export interface DeployKeyAttributes {
  /**
   * The key's numeric id in the repository.
   */
  keyId: number;

  /**
   * The public key as GitHub stores it (without the comment).
   */
  key: string;

  /**
   * The key's SHA-256 fingerprint, as `ssh-keygen -lf` prints it
   * (`SHA256:...`).
   */
  fingerprint: string;

  /**
   * The key's title.
   */
  title: string;

  /**
   * Whether the key can only read the repository.
   */
  readOnly: boolean;

  /**
   * Whether GitHub has verified the key.
   */
  verified: boolean;

  /**
   * ISO-8601 timestamp of when the key was added.
   */
  createdAt: string;

  /**
   * The key's REST API URL.
   */
  url: string;

  /**
   * Login of the user who added the key, when GitHub reports it.
   */
  addedBy: string | undefined;

  /**
   * ISO-8601 timestamp of the key's last use, when it has been used.
   */
  lastUsed: string | undefined;
}

export interface DeployKey extends Resource<
  "GitHub.DeployKey",
  DeployKeyProps,
  DeployKeyAttributes,
  never,
  GitHub.Providers
> {}

/**
 * An SSH deploy key that grants a machine access to one repository.
 *
 * GitHub has no endpoint to update a deploy key, so a new `title` or
 * `readOnly` removes the key and adds it again (its `keyId` changes), and a
 * new `key`, `owner`, `repository` or `baseUrl` replaces the resource. A key
 * with the same public key is removed before the new one is added, since
 * GitHub allows each public key only once. Deleting the resource removes the
 * key from the repository.
 *
 * A public key can be in use only once across GitHub. A key already on the
 * repository that this stack has no state for (for example after an
 * interrupted deploy) is taken over only with `--adopt`, and destroy leaves
 * it in place: deploy with `--adopt`, then destroy, to remove it. A key in
 * use anywhere else fails the deploy with `DeployKeyInUseElsewhere`.
 *
 * ### Read-Only Access
 * **Example:** Let a Server Clone a Repository
 * ```typescript
 * yield* GitHub.DeployKey("server", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   title: "production server",
 *   key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA... deploy@server",
 * });
 * ```
 *
 * ### Write Access
 * **Example:** Let a Machine Push to a Repository
 * ```typescript
 * yield* GitHub.DeployKey("release-bot", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   title: "release bot",
 *   key: releaseBotPublicKey,
 *   readOnly: false,
 * });
 * ```
 *
 * @resource
 * @product Repository
 */
export const DeployKey = Resource<DeployKey>("GitHub.DeployKey");

/**
 * The public key is already in use outside this repository (as a deploy
 * key on another repository, or as a user's SSH key), and GitHub allows one
 * use per key.
 */
export class DeployKeyInUseElsewhere extends Data.TaggedError("DeployKeyInUseElsewhere")<{
  readonly owner: string;
  readonly repository: string;
  readonly title: string;
}> {
  override get message(): string {
    return `The public key of deploy key "${this.title}" is already in use outside ${this.owner}/${this.repository} (as another repository's deploy key or a user's SSH key). GitHub allows each public key only once; generate a new key pair for this repository.`;
  }
}

export const DeployKeyProvider = () =>
  Provider.succeed(DeployKey, {
    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      const sameKey = normalizeKey(news.key) === normalizeKey(olds.key);
      if (
        !sameKey ||
        news.owner.toLowerCase() !== olds.owner.toLowerCase() ||
        news.repository.toLowerCase() !== olds.repository.toLowerCase() ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        // GitHub refuses a public key that is already in use, so the old
        // key must go before the same key is added again.
        return sameKey
          ? ({ action: "replace", deleteFirst: true } as const)
          : ({ action: "replace" } as const);
      }
      // A new title or access level on the same key: reconcile removes the
      // key and adds it again (GitHub has no update), so `keyId` changes.
      if (news.title !== olds.title || (news.readOnly ?? true) !== (olds.readOnly ?? true)) {
        return { action: "update" } as const;
      }
    }),

    read: Effect.fn(
      function* ({ olds, output }) {
        const found = yield* findKey(olds, output?.keyId);
        if (found === undefined) return undefined;
        const attrs = yield* attrsOf(found);
        // With no state, the key was added outside this stack (or by a create
        // whose state was lost): take it over only with `--adopt`, since a
        // change replaces it and destroying removes it.
        return output === undefined ? Unowned(attrs) : attrs;
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news, output }) {
        const repo = { owner: news.owner, repo: news.repository };
        const readOnly = news.readOnly ?? true;

        // Observe — by id, then by key content, so an interrupted create
        // (key added, state not written) is found instead of duplicated.
        let observed = yield* findKey(news, output?.keyId);

        // A key with other settings can't be updated in place: remove it so
        // it is added again with the desired ones.
        if (
          observed !== undefined &&
          (observed.title !== news.title || observed.read_only !== readOnly)
        ) {
          yield* Repos.deleteDeployKey({ ...repo, key_id: observed.id }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
          observed = undefined;
        }

        // Ensure — add the key. "Already in use" here means it is on this
        // repository (a race with another create) or somewhere else.
        if (observed === undefined) {
          observed = yield* Repos.createDeployKey({
            ...repo,
            title: news.title,
            key: news.key,
            read_only: readOnly,
          }).pipe(
            Effect.catchTag("DeployKeyAlreadyInUse", () =>
              Effect.flatMap(findKey(news, undefined), (existing) =>
                existing === undefined
                  ? Effect.fail(
                      new DeployKeyInUseElsewhere({
                        owner: news.owner,
                        repository: news.repository,
                        title: news.title,
                      }),
                    )
                  : Effect.succeed(existing),
              ),
            ),
          );
        }

        return yield* attrsOf(observed);
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    delete: Effect.fn(
      function* ({ olds, output }) {
        yield* Repos.deleteDeployKey({
          owner: olds.owner,
          repo: olds.repository,
          key_id: output.keyId,
        }).pipe(Effect.catchTag("NotFound", () => Effect.void));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

/** `type base64 [comment]` → `type base64`, the form GitHub stores. */
const normalizeKey = (key: string) => key.trim().split(/\s+/).slice(0, 2).join(" ");

/**
 * The deploy key with `keyId`, or failing that the one on the repository
 * whose public key matches `props.key`.
 */
const findKey = Effect.fn(function* (
  props: { owner: string; repository: string; key: string },
  keyId: number | undefined,
) {
  const repo = { owner: props.owner, repo: props.repository };
  if (keyId !== undefined) {
    const byId = yield* Repos.getDeployKey({ ...repo, key_id: keyId }).pipe(
      Effect.catchTag("NotFound", () => Effect.undefined),
    );
    if (byId !== undefined && normalizeKey(byId.key) === normalizeKey(props.key)) return byId;
  }
  const wanted = normalizeKey(props.key);
  const keys = yield* Stream.runCollect(Repos.listDeployKeys.items({ ...repo, per_page: 100 }));
  return keys.find((candidate) => normalizeKey(candidate.key) === wanted);
});

const attrsOf = (key: Repos.DeployKey) =>
  Effect.sync((): DeployKeyAttributes => ({
    keyId: key.id,
    key: key.key,
    fingerprint: fingerprintOf(key.key),
    title: key.title,
    readOnly: key.read_only,
    verified: key.verified,
    createdAt: key.created_at,
    url: key.url,
    addedBy: key.added_by ?? undefined,
    lastUsed: key.last_used ?? undefined,
  }));

const fingerprintOf = (key: string) => {
  const blob = key.trim().split(/\s+/)[1] ?? "";
  const digest = createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
};
