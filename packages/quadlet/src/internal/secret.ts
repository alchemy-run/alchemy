import * as Effect from "effect/Effect";
import type { Transport } from "./host.ts";
import { SystemctlError } from "./systemctl.ts";

/** A Podman secret as `podman secret inspect --showsecret` reports it. */
export interface StoredSecret {
  readonly id: string;
  /** The stored value: how drift is seen without hashing it. */
  readonly data: string;
  readonly labels: Record<string, string>;
}

/** The label that names the Alchemy instance that wrote a secret, so an old generation never removes a new one's. */
export const SECRET_INSTANCE_LABEL = "alchemy::instance";

const NO_SUCH_SECRET = /no such secret|no secret with name/i;

/** `podman secret inspect --showsecret`. `undefined` when there is no such secret. */
export const inspectSecret = (transport: Transport, name: string) => {
  const argv = ["podman", "secret", "inspect", "--showsecret", name];
  return transport.exec(argv).pipe(
    Effect.flatMap((result) => {
      if (result.exitCode !== 0) {
        return NO_SUCH_SECRET.test(result.stderr)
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

/** Every Podman secret on this machine that carries the label naming the Alchemy instance that wrote it. */
export const listOwnedSecrets = (transport: Transport) => {
  const argv = ["podman", "secret", "ls", "--format", "{{.Name}}"];
  return transport.exec(argv).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.forEach(
            result.stdout.split("\n").filter((line) => line.trim().length > 0),
            (name) =>
              inspectSecret(transport, name.trim()).pipe(
                Effect.map((stored) => ({ name, stored })),
              ),
          )
        : Effect.fail(
            new SystemctlError({
              args: argv,
              exitCode: result.exitCode,
              message: `${argv.join(" ")} exited ${result.exitCode}: ${result.stderr.trim()}`,
            }),
          ),
    ),
    Effect.map((all) =>
      all.flatMap(({ name, stored }) =>
        stored !== undefined && SECRET_INSTANCE_LABEL in stored.labels
          ? [{ name: name.trim(), stored }]
          : [],
      ),
    ),
  );
};

/**
 * `podman secret create --replace`: the value goes in on standard input, never
 * on a command line. A rewrite gives the secret a new id, which is how a
 * container that reads it learns it changed.
 */
export const storeSecret = (
  transport: Transport,
  name: string,
  value: string,
  labels: Record<string, string>,
) => {
  const argv = [
    "podman",
    "secret",
    "create",
    "--replace",
    ...Object.entries(labels).flatMap(([key, label]) => ["--label", `${key}=${label}`]),
    name,
    "-",
  ];
  return transport.exec(argv, { stdin: value }).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(
            new SystemctlError({
              args: argv.slice(0, -1),
              exitCode: result.exitCode,
              message: `podman secret create ${name} exited ${result.exitCode}: ${result.stderr.trim()}`,
            }),
          ),
    ),
  );
};

/** `podman secret rm`. A secret that is already gone is not an error. */
export const removeSecret = (transport: Transport, name: string) => {
  const argv = ["podman", "secret", "rm", name];
  return transport.exec(argv).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0 || NO_SUCH_SECRET.test(result.stderr)
        ? Effect.void
        : Effect.fail(
            new SystemctlError({
              args: argv,
              exitCode: result.exitCode,
              message: `${argv.join(" ")} exited ${result.exitCode}: ${result.stderr.trim()}`,
            }),
          ),
    ),
  );
};
