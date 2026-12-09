import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  hostIdentity,
  makeTransports,
  normalizeHost,
  type HostInput,
  type QuadletHost,
  type Transport,
} from "./internal/host.ts";
import { physicalNameOf } from "./internal/quadlet.ts";
import { SystemctlError } from "./internal/systemctl.ts";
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
 *   container: {
 *     Secret: [Output.interpolate`${password.secretName},type=env,target=POSTGRES_PASSWORD`],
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

interface StoredSecret {
  readonly id: string;
  readonly data: string;
  readonly labels: Record<string, string>;
}

const SECRET_INSTANCE_LABEL = "alchemy::instance";

/** `podman secret inspect --showsecret`: the stored value is how drift is seen. `undefined` when there is no such secret. */
const inspect = (transport: Transport, name: string) => {
  const argv = ["podman", "secret", "inspect", "--showsecret", name];
  return transport.exec(argv).pipe(
    Effect.flatMap((result) => {
      if (result.exitCode !== 0) {
        return /no such secret|no secret with name/i.test(result.stderr)
          ? Effect.succeed<StoredSecret | undefined>(undefined)
          : Effect.fail(
              new SystemctlError({
                args: argv,
                exitCode: result.exitCode,
                message: `${argv.join(" ")} exited ${result.exitCode}: ${result.stderr.trim()}`,
              }),
            );
      }
      return Effect.try({
        try: (): StoredSecret | undefined => {
          const [entry] = JSON.parse(result.stdout) as Array<{
            ID: string;
            SecretData?: string;
            Spec?: { Labels?: Record<string, string> | null };
          }>;
          return entry === undefined
            ? undefined
            : { id: entry.ID, data: entry.SecretData ?? "", labels: entry.Spec?.Labels ?? {} };
        },
        catch: (error) =>
          new SystemctlError({
            args: argv,
            exitCode: 0,
            message: `${argv.join(" ")} printed something that is not JSON: ${String(error)}`,
          }),
      });
    }),
  );
};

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
      const transports = yield* makeTransports;

      const desiredLabels = Effect.fn(function* (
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
        list: () => Effect.succeed([]),
        stables: ["secretName", "host"],

        lookup: Effect.fn(function* ({ name, host }) {
          return yield* transports.use(host, (transport) =>
            inspect(transport, name).pipe(
              Effect.map((stored) => (stored ? attributesOf(name, stored, host) : undefined)),
            ),
          );
        }),

        read: Effect.fn(function* ({ id, instanceId, olds, output, previous }) {
          if (olds === undefined) return undefined;
          const name = output?.secretName ?? (yield* physicalNameOf(id, olds, instanceId));
          return yield* transports.use(olds.host, (transport) =>
            Effect.gen(function* () {
              const stored = yield* inspect(transport, name);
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

        diff: Effect.fn(function* ({ id, instanceId, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          const name = yield* physicalNameOf(id, news, instanceId);
          if (olds) {
            const oldName = yield* physicalNameOf(id, olds, instanceId);
            if (oldName !== name || hostIdentity(olds.host) !== hostIdentity(news.host)) {
              return { action: "replace", deleteFirst: true } as const;
            }
          }
          if (!output) return undefined;

          // The props did not change, but the stored secret may have, out of band.
          return yield* transports.use(news.host, (transport) =>
            Effect.gen(function* () {
              const stored = yield* inspect(transport, name);
              if (stored === undefined || stored.data !== Redacted.value(news.value)) {
                return { action: "update" } as const;
              }
              return undefined;
            }),
          );
        }),

        reconcile: Effect.fn(function* ({ id, instanceId, news, session }) {
          const name = yield* physicalNameOf(id, news, instanceId);
          const labels = yield* desiredLabels(id, instanceId, news);
          const value = Redacted.value(news.value);
          return yield* transports.use(news.host, (transport) =>
            Effect.gen(function* () {
              // Observe, then write only the delta: a rewrite gives the secret a new id,
              // which restarts every container that reads it.
              const observed = yield* inspect(transport, name);
              if (
                observed === undefined ||
                observed.data !== value ||
                !deepEqual(observed.labels, labels)
              ) {
                const argv = [
                  "podman",
                  "secret",
                  "create",
                  "--replace",
                  ...Object.entries(labels).flatMap(([key, label]) => [
                    "--label",
                    `${key}=${label}`,
                  ]),
                  name,
                  "-",
                ];
                const result = yield* transport.exec(argv, { stdin: value });
                if (result.exitCode !== 0) {
                  return yield* new SystemctlError({
                    args: argv.slice(0, -1),
                    exitCode: result.exitCode,
                    message: `podman secret create ${name} exited ${result.exitCode}: ${result.stderr.trim()}`,
                  });
                }
                yield* session.note(`Stored secret ${name}`);
              }
              const stored = yield* inspect(transport, name);
              if (stored === undefined) {
                return yield* new SystemctlError({
                  args: ["podman", "secret", "inspect", name],
                  exitCode: 0,
                  message: `Secret '${name}' was created but Podman cannot find it.`,
                });
              }
              return attributesOf(name, stored, news.host);
            }),
          );
        }),

        delete: Effect.fn(function* ({ instanceId, output }) {
          return yield* transports.use(output.host, (transport) =>
            Effect.gen(function* () {
              const stored = yield* inspect(transport, output.secretName);
              if (stored === undefined) return;
              // A replacement under the same name rewrote the secret under its own
              // instance: the old generation must not remove it.
              const owner = stored.labels[SECRET_INSTANCE_LABEL];
              if (owner !== undefined && owner !== instanceId) return;
              const argv = ["podman", "secret", "rm", output.secretName];
              const result = yield* transport.exec(argv);
              if (
                result.exitCode !== 0 &&
                !/no such secret|no secret with name/i.test(result.stderr)
              ) {
                return yield* new SystemctlError({
                  args: argv,
                  exitCode: result.exitCode,
                  message: `${argv.join(" ")} exited ${result.exitCode}: ${result.stderr.trim()}`,
                });
              }
            }),
          );
        }),
      });
    }),
  );
