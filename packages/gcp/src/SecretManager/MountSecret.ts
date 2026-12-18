import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindMount } from "../internal/Mount.ts";
import type { Secret } from "./Secret.ts";

export interface MountSecretOptions {
  /**
   * Absolute path of the directory in the container the secret is mounted
   * in, e.g. `/etc/tls`.
   */
  path: string;
  /**
   * Name of the file, inside `path`, holding the secret's value.
   * @default "value"
   */
  fileName?: string;
  /**
   * Secret version to mount: a version number, an alias, or `latest`.
   * With `latest`, new instances read the newest version.
   * @default "latest"
   */
  version?: string;
}

/** A secret mounted into the running container. */
export interface MountedSecret {
  /** The directory the secret is mounted in (the `path` option). */
  readonly path: string;
  /** The file holding the secret's value, `{path}/{fileName}`. */
  readonly file: string;
}

/**
 * Mount a Secret Manager secret as a file into the Cloud Run service, job
 * or worker pool this program runs in. The runtime service account is
 * granted `roles/secretmanager.secretAccessor` on the secret.
 *
 * ### Mount a secret as a file
 * **Example:** A service that reads a TLS key from a file
 * ```typescript
 * export class Api extends GCP.Run.Service<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const key = yield* GCP.SecretManager.MountSecret(TlsKey, {
 *       path: "/etc/tls",
 *       fileName: "key.pem",
 *     });
 *     const fs = yield* FileSystem.FileSystem;
 *     return {
 *       fetch: fs.readFileString(key.file).pipe(
 *         Effect.map(() => HttpServerResponse.text("ok")),
 *         Effect.orDie,
 *       ),
 *     };
 *   }).pipe(Effect.provide(GCP.SecretManager.MountSecretLive)),
 * ) {}
 * ```
 *
 * @binding
 * @category SecretManager
 */
export interface MountSecret extends Binding.Service<
  MountSecret,
  "GCP.SecretManager.MountSecret",
  (secret: Secret, options: MountSecretOptions) => Effect.Effect<MountedSecret>
> {}

export const MountSecret = Binding.Service<MountSecret>("GCP.SecretManager.MountSecret", {
  local: true,
});

/**
 * {@link MountSecret}: attaches a secret volume and the accessor grant to
 * the host at deploy time; at runtime it returns the file's path.
 *
 * @layer
 * @provides GCP.SecretManager.MountSecret
 * @category SecretManager
 */
export const MountSecretLive = Layer.succeed(
  MountSecret,
  Effect.fn("GCP.SecretManager.MountSecret")(function* (
    secret: Secret,
    options: MountSecretOptions,
  ) {
    const fileName = options.fileName ?? "value";
    if (!globalThis.__ALCHEMY_RUNTIME__) {
      yield* bindMount({
        binding: "GCP.SecretManager.MountSecret",
        target: secret,
        volume: {
          source: {
            secret: {
              secret: secret.name,
              items: [{ version: options.version ?? "latest", path: fileName }],
            },
          },
          mountPath: options.path,
        },
        iam: [
          {
            role: "roles/secretmanager.secretAccessor",
            resource: { kind: "secretmanager.secret", name: secret.name },
          },
        ],
      });
    }
    return { path: options.path, file: `${options.path.replace(/\/+$/, "")}/${fileName}` };
  }),
);
