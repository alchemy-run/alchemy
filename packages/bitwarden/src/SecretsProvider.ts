import { SuppressMissingProviderConfig } from "alchemy/Auth/Profile";
import { logLoadedKeys } from "alchemy/Secrets/Log";
import {
  CredentialsConfig,
  resolveSecretsOption,
  type SecretsLayer,
  type SecretsOption,
} from "alchemy/Secrets/Provider";
import { UserFacingError } from "alchemy/UserFacingError";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const Reference = Schema.Struct({
  itemId: Schema.String.check(Schema.isUUID()),
  field: Schema.Union([
    Schema.Literals(["username", "password", "notes"]),
    Schema.Struct({ custom: Schema.NonEmptyString }),
  ]),
});

/** Select a field from a Password Manager item by its UUID. */
export interface SecretReference {
  readonly itemId: string;
  readonly field: "username" | "password" | "notes" | { readonly custom: string };
}

export interface SecretReferencesOptions {
  /** Map Effect Config keys to Password Manager item fields. */
  readonly references: Readonly<Record<string, SecretReference>>;
}

const NullableString = Schema.String.pipe(Schema.NullOr, Schema.optional);

const decodeItem = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      notes: NullableString,
      login: Schema.Struct({ username: NullableString, password: NullableString }).pipe(
        Schema.NullOr,
        Schema.optional,
      ),
      fields: Schema.Struct({
        name: NullableString,
        value: NullableString,
        type: Schema.Number,
      }).pipe(Schema.Array, Schema.NullOr, Schema.optional),
    }),
  ),
);

/** A vault load failed without retaining any CLI output or credentials. */
export class BitwardenError extends Data.TaggedError("BitwardenError")<{
  readonly reason:
    | "MissingSession"
    | "CliUnavailable"
    | "UnsupportedCli"
    | "TimedOut"
    | "CommandFailed"
    | "InvalidReference"
    | "InvalidItem"
    | "MissingField"
    | "AmbiguousField";
  readonly configKey?: string;
}> {
  readonly [UserFacingError] = true;

  override get message() {
    const target =
      this.configKey === undefined ? "the CLI version" : `config key '${this.configKey}'`;
    switch (this.reason) {
      case "MissingSession":
        return "Bitwarden requires BW_SESSION. Log in and unlock the vault with bw before running Alchemy.";
      case "CliUnavailable":
        return "Bitwarden could not start bw. Install the Bitwarden CLI and put it on PATH.";
      case "UnsupportedCli":
        return "Bitwarden requires CLI version 2026.8.0 or later. Check bw --version.";
      case "TimedOut":
        return `Bitwarden timed out while reading ${target}.`;
      case "CommandFailed":
        return `Bitwarden could not read ${target}. Check the CLI profile, unlocked session, and item access.`;
      case "InvalidReference":
        return `Bitwarden received an invalid reference for ${target}. Use an item UUID and a supported field.`;
      case "InvalidItem":
        return `Bitwarden returned invalid item data for ${target}.`;
      case "MissingField":
        return `Bitwarden could not find a readable field for ${target}.`;
      case "AmbiguousField":
        return `Bitwarden found more than one custom field for ${target}.`;
    }
  }
}

const cliOverrides = {
  BW_SESSION: undefined,
  BW_RESPONSE: undefined,
  BW_QUIET: undefined,
  BW_CLEANEXIT: undefined,
  BITWARDENCLI_DEBUG: undefined,
};

const runCli = (
  args: ReadonlyArray<string>,
  session?: Redacted.Redacted<string>,
  configKey?: string,
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // Windows treats differently cased names as the same environment variable.
    const inheritedOverrides = Object.keys(process.env).filter((name) =>
      Object.hasOwn(cliOverrides, name.toUpperCase()),
    );
    const child = yield* spawner.spawn(
      ChildProcess.make("bw", args, {
        shell: false,
        extendEnv: true,
        env: {
          ...cliOverrides,
          ...Object.fromEntries(inheritedOverrides.map((name) => [name, undefined])),
          BW_SESSION: session,
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        forceKillAfter: "3 seconds",
      }),
    );
    const stdout = yield* child.stdout.pipe(Stream.decodeText, Stream.mkString);
    if ((yield* child.exitCode) !== 0) {
      return yield* new BitwardenError({ reason: "CommandFailed", configKey });
    }
    return stdout;
  }).pipe(
    Effect.scoped,
    Effect.timeout("30 seconds"),
    Effect.mapError((error) => {
      if (error._tag === "BitwardenError") return error;
      if (Cause.isTimeoutError(error)) return new BitwardenError({ reason: "TimedOut", configKey });
      return new BitwardenError({
        reason: error.reason._tag === "NotFound" ? "CliUnavailable" : "CommandFailed",
        configKey,
      });
    }),
  );

const readSession = Config.Redacted("BW_SESSION").pipe(
  Effect.provide(CredentialsConfig),
  Effect.mapError(() => new BitwardenError({ reason: "MissingSession" })),
  Effect.filterOrFail(
    (session) => Redacted.value(session).trim().length > 0,
    () => new BitwardenError({ reason: "MissingSession" }),
  ),
);

const checkVersion = Effect.gen(function* () {
  const output = yield* runCli(["--version"]);
  const version = /^(\d{4})\.(\d{1,2})\.\d+$/.exec(output.trim());
  const year = Number(version?.[1]);
  const month = Number(version?.[2]);
  if (!(year > 2026 || (year === 2026 && month >= 8))) {
    return yield* new BitwardenError({ reason: "UnsupportedCli" });
  }
});

const readItem = Effect.fn(function* (
  itemId: string,
  session: Redacted.Redacted<string>,
  configKey: string,
) {
  const output = yield* runCli(["get", "item", itemId, "--nointeraction"], session, configKey);
  const item = decodeItem(output);
  if (Option.isNone(item) || item.value.id.toLowerCase() !== itemId) {
    return yield* new BitwardenError({ reason: "InvalidItem", configKey });
  }
  return item.value;
});

type Item = Effect.Success<ReturnType<typeof readItem>>;

const readField = Effect.fn(function* (
  item: Item,
  field: SecretReference["field"],
  configKey: string,
) {
  let value: string | null | undefined;
  if (typeof field === "string") {
    value = field === "notes" ? item.notes : item.login?.[field];
  } else {
    const matches = item.fields?.filter(({ name }) => name === field.custom) ?? [];
    if (matches.length > 1) {
      return yield* new BitwardenError({ reason: "AmbiguousField", configKey });
    }
    const match = matches[0];
    if (match?.type === 0 || match?.type === 1) value = match.value;
  }
  if (typeof value !== "string") {
    return yield* new BitwardenError({ reason: "MissingField", configKey });
  }
  return value;
});

/** Load chosen Bitwarden Password Manager or Vaultwarden fields into Effect Config. */
export const SecretReferences = (options: SecretsOption<SecretReferencesOptions>) =>
  new BitwardenSecretsProvider({
    layer: ConfigProvider.layerAdd(
      Effect.gen(function* () {
        if (yield* SuppressMissingProviderConfig) return ConfigProvider.fromEnv({ env: {} });
        const { references } = yield* resolveSecretsOption(options);
        const entries = Object.entries(references);
        if (entries.length === 0) return ConfigProvider.fromEnv({ env: {} });

        const selections = yield* Effect.forEach(entries, ([configKey, value]) => {
          const reference = Schema.decodeOption(Reference)(value);
          return Option.isNone(reference)
            ? Effect.fail(new BitwardenError({ reason: "InvalidReference", configKey }))
            : Effect.succeed({ configKey, ...reference.value });
        });
        const session = yield* readSession;
        yield* checkVersion;
        const items = new Map<string, Item>();
        const env: Array<readonly [string, string]> = [];
        for (const { itemId, field, configKey } of selections) {
          const id = itemId.toLowerCase();
          let item = items.get(id);
          if (item === undefined) {
            item = yield* readItem(id, session, configKey);
            items.set(id, item);
          }
          env.push([configKey, yield* readField(item, field, configKey)]);
        }
        yield* logLoadedKeys("Bitwarden", Object.keys(references));
        return ConfigProvider.fromEnv({ env: Object.fromEntries(env), preserveEmptyStrings: true });
      }),
      { asPrimary: true },
    ),
  });

/** A stack secrets entry backed by selected Password Manager fields. */
export class BitwardenSecretsProvider extends Data.TaggedClass(
  "alchemy/SecretProvider::Bitwarden",
)<{
  readonly layer: SecretsLayer;
}> {}
