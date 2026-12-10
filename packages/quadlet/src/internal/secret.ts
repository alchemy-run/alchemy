import { deepEqual } from "alchemy/Diff";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { QUADLET_CONCURRENCY, type Transport } from "./host.ts";
import { command, QuadletOutputError } from "./systemctl.ts";

/** A Podman secret as `podman secret inspect --showsecret` reports it. */
export interface StoredSecret {
  readonly id: string;
  /** The stored value: how drift is seen without hashing it. Redacted so it never reaches a log or a span. */
  readonly data: Redacted.Redacted<string>;
  readonly labels: Record<string, string>;
  /** The driver that holds it, with every option Podman filled in. */
  readonly driver: { readonly name: string; readonly options: Record<string, string> };
}

/**
 * The driver a secret is asked for. A `name` left out accepts whichever driver
 * the machine's `containers.conf` defaults to, and `options` are only the ones
 * the user set: Podman adds its own, such as the `file` driver's `path`.
 */
export interface SecretDriver {
  readonly name: string | undefined;
  readonly options: Record<string, string>;
}

export const DEFAULT_DRIVER: SecretDriver = { name: undefined, options: {} };

/** Whether a stored secret lives in the driver asked for, with the options asked for. */
export const driverMatches = (stored: StoredSecret, driver: SecretDriver) =>
  (driver.name === undefined || stored.driver.name === driver.name) &&
  Object.entries(driver.options).every(([key, value]) => stored.driver.options[key] === value);

/** Whether a stored secret holds `value`: the one place both sides are unwrapped. */
export const holds = (stored: StoredSecret, value: Redacted.Redacted<string>) =>
  Redacted.value(stored.data) === Redacted.value(value);

/** Whether a secret must be (re)written: it is missing, holds another value, was relabelled, or is in another driver. */
export const drifted = (
  stored: StoredSecret | undefined,
  value: Redacted.Redacted<string>,
  labels: Record<string, string>,
  driver: SecretDriver = DEFAULT_DRIVER,
) =>
  stored === undefined ||
  !holds(stored, value) ||
  !deepEqual(stored.labels, labels) ||
  !driverMatches(stored, driver);

/**
 * `--driver-opts` is a comma-separated list read as CSV, so an option whose
 * value holds a comma or a quote is quoted whole.
 */
const driverOption = (key: string, value: string) => {
  const pair = `${key}=${value}`;
  return /[",]/.test(pair) ? `"${pair.replaceAll('"', '""')}"` : pair;
};

/** The label that names the Alchemy instance that wrote a secret, so an old generation never removes a new one's. */
export const SECRET_INSTANCE_LABEL = "alchemy::instance";

const NO_SUCH_SECRET = /no such secret|no secret with name/i;

/** What `podman secret inspect` prints: a list with one entry per secret. */
const InspectOutput = Schema.Array(
  Schema.Struct({
    ID: Schema.String,
    SecretData: Schema.optional(Schema.String),
    Spec: Schema.optional(
      Schema.Struct({
        Labels: Schema.optional(Schema.Record(Schema.String, Schema.String).pipe(Schema.NullOr)),
        Driver: Schema.optional(
          Schema.Struct({
            Name: Schema.String,
            Options: Schema.optional(
              Schema.Record(Schema.String, Schema.String).pipe(Schema.NullOr),
            ),
          }),
        ),
      }),
    ),
  }),
).pipe(Schema.fromJsonString);

const decodeInspect = Schema.decodeEffect(InspectOutput);

/** `podman secret inspect --showsecret`. `undefined` when there is no such secret. */
export const inspectSecret = Effect.fn("quadlet.secret.inspect")(function* (
  transport: Transport,
  name: string,
) {
  yield* Effect.annotateCurrentSpan({ secret: name });
  const argv = ["podman", "secret", "inspect", "--showsecret", name];
  const result = yield* command(transport, argv, {
    accept: (r) => NO_SUCH_SECRET.test(r.stderr),
    // `--showsecret` is for the output, which is never echoed on failure.
    display: ["podman", "secret", "inspect", name],
  });
  if (result.exitCode !== 0) return undefined;
  const [entry] = yield* decodeInspect(result.stdout).pipe(
    Effect.mapError(
      (cause) =>
        new QuadletOutputError({
          args: argv,
          message: `podman secret inspect ${name} printed something unexpected: ${cause.message}`,
          cause,
        }),
    ),
  );
  return entry === undefined
    ? undefined
    : ({
        id: entry.ID,
        data: Redacted.make(entry.SecretData ?? ""),
        labels: entry.Spec?.Labels ?? {},
        driver: {
          name: entry.Spec?.Driver?.Name ?? "file",
          options: entry.Spec?.Driver?.Options ?? {},
        },
      } satisfies StoredSecret);
});

/** Every Podman secret on this machine that carries the label naming the Alchemy instance that wrote it. */
export const listOwnedSecrets = Effect.fn("quadlet.secret.listOwned")(function* (
  transport: Transport,
) {
  const result = yield* command(transport, ["podman", "secret", "ls", "--format", "{{.Name}}"]);
  const names = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const all = yield* Effect.forEach(
    names,
    (name) => inspectSecret(transport, name).pipe(Effect.map((stored) => ({ name, stored }))),
    { concurrency: QUADLET_CONCURRENCY },
  );
  return all.flatMap(({ name, stored }) =>
    stored !== undefined && SECRET_INSTANCE_LABEL in stored.labels ? [{ name, stored }] : [],
  );
});

/**
 * `podman secret create --replace`: the value goes in on standard input, never
 * on a command line. A rewrite gives the secret a new id, which is how a
 * container that reads it learns it changed.
 */
export const storeSecret = Effect.fn("quadlet.secret.store")(function* (
  transport: Transport,
  name: string,
  value: Redacted.Redacted<string>,
  labels: Record<string, string>,
  driver: SecretDriver = DEFAULT_DRIVER,
) {
  yield* Effect.annotateCurrentSpan({ secret: name });
  const argv = [
    "podman",
    "secret",
    "create",
    "--replace",
    ...(driver.name === undefined ? [] : ["--driver", driver.name]),
    ...Object.entries(driver.options).flatMap(([key, option]) => [
      "--driver-opts",
      driverOption(key, option),
    ]),
    ...Object.entries(labels).flatMap(([key, label]) => ["--label", `${key}=${label}`]),
    name,
    "-",
  ];
  // The value is unwrapped here, into the bytes of standard input, and nowhere else.
  const stdin = yield* Effect.sync(() => new TextEncoder().encode(Redacted.value(value)));
  yield* command(transport, argv, { stdin, display: argv.slice(0, -1) });
});

/** `podman secret rm`. A secret that is already gone is not an error. */
export const removeSecret = Effect.fn("quadlet.secret.remove")(function* (
  transport: Transport,
  name: string,
) {
  yield* Effect.annotateCurrentSpan({ secret: name });
  yield* command(transport, ["podman", "secret", "rm", name], {
    accept: (r) => NO_SUCH_SECRET.test(r.stderr),
  });
});
