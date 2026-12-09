import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  hostIdentity,
  QuadletTransports,
  normalizeHost,
  type HostInput,
  type QuadletHost,
} from "./internal/host.ts";
import { physicalNameOf } from "./internal/quadlet.ts";
import {
  driverMatches,
  drifted,
  holds,
  inspectSecret,
  listOwnedSecrets,
  removeSecret,
  SECRET_INSTANCE_LABEL,
  storeSecret,
  type SecretDriver,
  type StoredSecret,
} from "./internal/secret.ts";
import { QuadletOutputError } from "./internal/systemctl.ts";
import type { Providers } from "./Providers.ts";

export interface SecretProps {
  /**
   * The secret's value. It is held as `Redacted` and handed to Podman on
   * standard input, so it never appears on a command line, in a Quadlet file
   * or in `systemctl show`.
   */
  value: Redacted.Redacted<string>;
  /**
   * Name of the Podman secret.
   * @default Generated from the stack, stage and logical id, lowercase and at most 63 characters.
   */
  name?: string;
  /**
   * The machine the secret is created on: `ssh://user@host:port`, `user@host`,
   * or an object. Leave it out for the machine that runs the deploy. Changing
   * it replaces the resource.
   *
   * Podman keeps secrets per user: the secret lives in the store of the user
   * the deploy connects as, which is the user a `user` unit runs as, and root
   * for a `system` unit.
   */
  host?: HostInput;
  /**
   * Labels stored on the secret. Keys beginning with `alchemy::` are reserved
   * for Alchemy's ownership metadata.
   */
  labels?: Record<string, string>;
  /**
   * The Podman secret driver that stores the value. `file` keeps it in Podman's
   * own store, `pass` in the `pass` password manager (it needs `gpg`, which is
   * not exercised by Alchemy's tests) and `shell` in whatever the scripts named
   * in `driverOptions` do with it. Changing it replaces the secret, since a
   * secret cannot move between drivers.
   * @default the driver of the machine's `containers.conf`, `file` unless set
   */
  driver?: "file" | "pass" | "shell";
  /**
   * Options for the driver, passed as `--driver-opts`: `path` for `file`,
   * `store`, `gpg_id` and `key` for `pass`, and the `list`, `lookup`, `store`
   * and `delete` scripts for `shell`. Changing them replaces the secret.
   */
  driverOptions?: Record<string, string>;
}

/** Props for `Secret.lookup`: find a Podman secret this stack does not manage. */
export interface SecretLookup {
  /** Name of the Podman secret. */
  name: string;
  /** The machine the secret is on. @default the machine that runs the deploy */
  host?: HostInput;
}

export interface SecretAttributes {
  /** Name of the Podman secret. A container refers to it as `Secret=<secretName>`. */
  secretName: string;
  /**
   * Podman's identifier for the stored secret. It changes each time the value
   * is rewritten, which is how a container notices a rotation.
   */
  secretId: string;
  /** The machine the secret is on, `undefined` for the one that runs the deploy. */
  host: QuadletHost | undefined;
}

export interface Secret extends Resource<
  "Quadlet.Secret",
  SecretProps,
  SecretAttributes,
  never,
  Providers,
  SecretLookup
> {}

/**
 * A Podman secret: a value Podman stores outside every unit file and mounts
 * into containers as an environment variable or a file.
 *
 * A password put in `Environment=` is rendered into the generated service's
 * `ExecStart`, which every local user can read with `systemctl cat` and
 * `systemctl show`, and into a world-readable Quadlet file. A secret never is.
 * Podman stores it with 0600 permissions and passes it to the container at
 * start.
 *
 * Alchemy reads the stored value back to detect drift, so a secret changed
 * with `podman secret create --replace` is put back on the next deploy. A
 * container only reads its secrets at start: use a typed `secrets` entry on
 * `Quadlet.Container`, which restarts the container when the secret is
 * rotated.
 *
 * ### Creating a secret
 * **Example:** A database password in a container
 * ```typescript
 * const password = yield* Quadlet.Secret("DbPassword", {
 *   value: Redacted.make("hunter2"),
 * });
 * const db = yield* Quadlet.Container("Postgres", {
 *   image: "docker.io/library/postgres:17",
 *   secrets: [{ secret: password, type: "env", target: "POSTGRES_PASSWORD" }],
 * });
 * ```
 *
 * ### Choosing where a secret is stored
 * **Example:** A secret kept outside Podman's own store by the `shell` driver
 * ```typescript
 * const token = yield* Quadlet.Secret("ApiToken", {
 *   value: Redacted.make("s3cret"),
 *   driver: "shell",
 *   driverOptions: {
 *     list: "/opt/secrets/list",
 *     lookup: "/opt/secrets/lookup",
 *     store: "/opt/secrets/store",
 *     delete: "/opt/secrets/delete",
 *   },
 * });
 * ```
 *
 * ### Looking up a secret
 * **Example:** Use a secret created by hand
 * ```typescript
 * const existing = Quadlet.Secret.lookup({ name: "registry-token" });
 * ```
 *
 * @resource
 * @product Secret
 */
export const Secret = Resource<Secret>("Quadlet.Secret");

const driverOf = (props: SecretProps): SecretDriver => ({
  name: props.driver,
  options: props.driverOptions ?? {},
});

const attributesOf = (
  name: string,
  stored: StoredSecret,
  host: HostInput | undefined,
): SecretAttributes => ({
  secretName: name,
  secretId: stored.id,
  host: normalizeHost(host),
});

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.gen(function* () {
      const transports = yield* QuadletTransports;

      const desiredLabels = Effect.fn("quadlet.secret.labels")(function* (
        id: string,
        instanceId: string,
        props: SecretProps,
      ) {
        return {
          ...props.labels,
          ...(yield* createInternalTags(id)),
          [SECRET_INSTANCE_LABEL]: instanceId,
        };
      });

      return Secret.Provider.of({
        // The secrets this machine's Podman holds that Alchemy wrote: how `pnpm nuke` finds a leaked one.
        list: () =>
          transports.use(undefined, (transport) =>
            listOwnedSecrets(transport).pipe(
              Effect.map((owned) =>
                owned.map(({ name, stored }) => attributesOf(name, stored, undefined)),
              ),
            ),
          ),
        stables: ["secretName", "host"],

        lookup: Effect.fn("quadlet.secret.lookup")(function* ({ name, host }) {
          return yield* transports.use(host, (transport) =>
            inspectSecret(transport, name).pipe(
              Effect.map((stored) => (stored ? attributesOf(name, stored, host) : undefined)),
            ),
          );
        }),

        read: Effect.fn("quadlet.secret.read")(function* ({
          id,
          instanceId,
          olds,
          output,
          previous,
        }) {
          if (olds === undefined) return undefined;
          const name = output?.secretName ?? (yield* physicalNameOf(id, olds, instanceId));
          return yield* transports.use(olds.host, (transport) =>
            Effect.gen(function* () {
              const stored = yield* inspectSecret(transport, name);
              if (stored === undefined) return undefined;
              const attrs = attributesOf(name, stored, olds.host);
              if (output) return attrs;
              // Without prior state, adopt only a secret that carries our branding.
              return (yield* hasAlchemyTags(id, stored.labels))
                ? attrs
                : unownedUnlessPrevious(attrs, previous, "secretName");
            }),
          );
        }),

        diff: Effect.fn("quadlet.secret.diff")(function* ({ id, instanceId, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          const name = yield* physicalNameOf(id, news, instanceId);
          if (olds) {
            const oldName = yield* physicalNameOf(id, olds, instanceId);
            if (
              oldName !== name ||
              hostIdentity(olds.host) !== hostIdentity(news.host) ||
              olds.driver !== news.driver ||
              !deepEqual(olds.driverOptions ?? {}, news.driverOptions ?? {})
            ) {
              return { action: "replace", deleteFirst: true } as const;
            }
          }
          if (!output) return undefined;

          // The props did not change, but the stored secret may have, out of band.
          return yield* transports.use(news.host, (transport) =>
            Effect.gen(function* () {
              const stored = yield* inspectSecret(transport, name);
              if (
                stored === undefined ||
                !holds(stored, news.value) ||
                !driverMatches(stored, driverOf(news))
              ) {
                return { action: "update" } as const;
              }
              return undefined;
            }),
          );
        }),

        reconcile: Effect.fn("quadlet.secret.reconcile")(function* ({
          id,
          instanceId,
          news,
          session,
        }) {
          const name = yield* physicalNameOf(id, news, instanceId);
          const labels = yield* desiredLabels(id, instanceId, news);
          const value = news.value;
          return yield* transports.use(news.host, (transport) =>
            Effect.gen(function* () {
              // Observe, then write only the delta: a rewrite gives the secret a new id,
              // which restarts every container that reads it.
              const observed = yield* inspectSecret(transport, name);
              if (drifted(observed, value, labels, driverOf(news))) {
                yield* storeSecret(transport, name, value, labels, driverOf(news));
                yield* session.note(`Stored secret ${name}`);
              }
              const stored = yield* inspectSecret(transport, name);
              if (stored === undefined) {
                return yield* new QuadletOutputError({
                  args: ["podman", "secret", "inspect", name],
                  message: `Secret '${name}' was created but Podman cannot find it.`,
                });
              }
              return attributesOf(name, stored, news.host);
            }),
          );
        }),

        delete: Effect.fn("quadlet.secret.delete")(function* ({ instanceId, output }) {
          return yield* transports.use(output.host, (transport) =>
            Effect.gen(function* () {
              const stored = yield* inspectSecret(transport, output.secretName);
              if (stored === undefined) return;
              // A replacement under the same name rewrote the secret under its own
              // instance: the old generation must not remove it.
              const owner = stored.labels[SECRET_INSTANCE_LABEL];
              // Nuke passes no instance id: everything it lists is meant to go.
              if (instanceId !== "" && owner !== undefined && owner !== instanceId) return;
              yield* removeSecret(transport, output.secretName);
            }),
          );
        }),
      });
    }),
  );
