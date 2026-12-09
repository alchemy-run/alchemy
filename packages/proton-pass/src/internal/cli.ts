import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Predicate from "effect/Predicate";
import { ChildProcess } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { ProtonPassResolvedCredentials } from "../AuthProvider.ts";
import {
  ProtonPassAuthError,
  ProtonPassCliError,
  ProtonPassCliNotFoundError,
  ProtonPassDuplicateFieldError,
  ProtonPassItemError,
  ProtonPassNotLoggedInError,
  ProtonPassReferenceError,
  ProtonPassTimeoutError,
  type ProtonPassOperation,
  type ProtonPassReferenceErrorType,
} from "../Errors.ts";

const COMMAND = "pass-cli";

/**
 * `pass-cli inject` resolves a whole template in one call. Before 2.4.0 it
 * could replace the wrong reference when a template held several.
 */
const INJECT_SINCE = [2, 4, 0] as const;

/** References read at once when they can't go through `inject`; each is one CLI call. */
const READ_CONCURRENCY = 4;

interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Run `pass-cli` without a shell or a terminal, so it can never prompt.
 * Credentials travel only in `env`, never in argv where `ps` would show them.
 */
const run = (
  operation: ProtonPassOperation,
  args: ReadonlyArray<string>,
  env: Record<string, string>,
  stdin?: string,
) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(COMMAND, [...args], {
      shell: false,
      env: { PROTON_PASS_NO_UPDATE_CHECK: "1", ...env },
      extendEnv: true,
      stdin: stdin === undefined ? "ignore" : Stream.make(new TextEncoder().encode(stdin)),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = yield* Effect.all(
      [
        handle.exitCode,
        handle.stdout.pipe(Stream.decodeText, Stream.mkString),
        handle.stderr.pipe(Stream.decodeText, Stream.mkString),
      ],
      { concurrency: 3 },
    );
    return { exitCode: Number(exitCode), stdout, stderr } satisfies CliResult;
  }).pipe(
    Effect.scoped,
    // The spawn error may carry the environment, so only its kind is kept.
    Effect.mapError((cause) =>
      cause.reason._tag === "NotFound"
        ? new ProtonPassCliNotFoundError({ command: COMMAND })
        : new ProtonPassCliError({ operation }),
    ),
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.fail(new ProtonPassTimeoutError({ operation })),
    }),
  );

/**
 * The CLI's own message lines: `Error: …` and each numbered cause under it.
 * Its log lines open with a timestamp, so no pattern below matches them, and
 * every pattern is anchored because the messages quote vault, item and field
 * names.
 */
const messagesOf = (stderr: string) =>
  stderr.split(/\r?\n/).map((line) => line.replace(/^\s*(?:Error: |\d+: )?/, ""));

const notLoggedIn = (stderr: string) =>
  /requires an authenticated client|there is no session|not logged in|session has been invalidated/i.test(
    stderr,
  );

/**
 * The causes `pass-cli` gives for a malformed or refused token. Its login-flow
 * wrapper also covers network and server failures, so it isn't matched.
 */
const tokenRejected = (stderr: string) =>
  messagesOf(stderr).some((message) =>
    /^(invalid personal access token token format|personal access token token must\b|failed to decode personal access token key|this personal access token is invalid, expired or has been deleted)/i.test(
      message,
    ),
  );

/** Classify a failed read by the CLI's fixed phrases; the message itself is dropped. */
const referenceErrorType = (stderr: string): ProtonPassReferenceErrorType | undefined => {
  const messages = messagesOf(stderr);
  const says = (phrase: RegExp) => messages.some((message) => phrase.test(message));
  return says(/^could not find vault\b/i)
    ? "vaultNotFound"
    : says(/^could not find item\b/i)
      ? "itemNotFound"
      : says(/^field (does not exist\b|'.*' not found\b)/i)
        ? "fieldNotFound"
        : says(/^invalid (item |secret )?reference/i)
          ? "parsing"
          : undefined;
};

/** `item view` ends a field value with one `\n` of its own (`println!`, on every platform). */
const stripTrailingNewline = (value: string) => value.replace(/\n$/, "");

/**
 * A personal access token logs in to a throwaway session directory, so the
 * user's own `pass-cli` session is never replaced. The session is logged out
 * and the directory removed when the scope closes.
 */
const sessionEnv = Effect.fn("proton-pass.session")(function* (
  credentials: ProtonPassResolvedCredentials,
) {
  if (credentials.method === "cli-session") return {};
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs
    .makeTempDirectoryScoped({ prefix: "alchemy-proton-pass-" })
    .pipe(Effect.mapError(() => new ProtonPassCliError({ operation: "login" })));
  // The session is encrypted with a key that lives only in this process and the
  // CLI's environment, so a directory left behind by a killed process can't be read.
  const random = yield* SecureRandom.SecureRandom;
  const env = {
    PROTON_PASS_SESSION_DIR: directory,
    PROTON_PASS_KEY_PROVIDER: "env",
    PROTON_PASS_ENCRYPTION_KEY: `${yield* random.uuidV4()}${yield* random.uuidV4()}`,
  };
  // Registered before login: the server can hold a session even when login
  // fails or is interrupted after creating it. Logging out revokes it; a
  // failure there loses nothing. It runs before the directory is removed.
  yield* Effect.addFinalizer(() => run("logout", ["logout"], env).pipe(Effect.ignore));
  const login = yield* run("login", ["login"], {
    ...env,
    PROTON_PASS_PERSONAL_ACCESS_TOKEN: Redacted.value(credentials.token),
  });
  if (login.exitCode !== 0) {
    return yield* tokenRejected(login.stderr)
      ? new ProtonPassAuthError()
      : new ProtonPassCliError({ operation: "login", exitCode: login.exitCode });
  }
  return env;
});

/**
 * A failed read is a missing session, the caller's error for a missing or
 * malformed reference, or an unclassified CLI failure (network, locked
 * session), which says nothing about the reference itself.
 */
const readError = <E>(
  result: CliResult,
  onRead: (errorType: ProtonPassReferenceErrorType) => E,
): ProtonPassNotLoggedInError | ProtonPassCliError | E => {
  const errorType = referenceErrorType(result.stderr);
  if (errorType !== undefined) return onRead(errorType);
  return notLoggedIn(result.stderr)
    ? new ProtonPassNotLoggedInError()
    : new ProtonPassCliError({ operation: "read", exitCode: result.exitCode });
};

/**
 * `pass://vault/item/field`: without a field the CLI prints the whole item. A
 * `?` or `#` ends the path, so a field after one is no field at all.
 */
const hasField = (reference: string) =>
  /^pass:\/\/[^/?#]+\/[^/?#]+\/+[^/?#]/.test(reference.trim());

/**
 * A template ends a reference at `}` and trims it, so a reference it can't
 * hold exactly is left for `item view` to judge.
 */
const fitsTemplate = (reference: string) =>
  !/[}\r\n]/.test(reference) && reference === reference.trim();

const supportsInject = (env: Record<string, string>) =>
  Effect.map(run("read", ["--version"], env), (result) => {
    const version = /(\d+)\.(\d+)\.(\d+)/.exec(result.stdout)?.slice(1).map(Number);
    if (version === undefined) return false;
    for (const [index, since] of INJECT_SINCE.entries()) {
      if (version[index] !== since) return version[index] > since;
    }
    return true;
  });

/**
 * Resolve references through one `pass-cli inject` call: a template with one
 * reference per line, each value framed by a random marker so values holding
 * newlines or the template's own syntax come back byte for byte. Returns
 * nothing when the output isn't framed as expected or the failure names no
 * reference, so the caller reads them one by one instead.
 */
const injectReferences = Effect.fn("proton-pass.inject")(function* (
  references: ReadonlyArray<string>,
  keyOf: ReadonlyMap<string, string>,
  env: Record<string, string>,
) {
  const values = new Map<string, string>();
  if (references.length === 0) return values;
  const random = yield* SecureRandom.SecureRandom;
  const marker = yield* random.uuidV4();
  const template = `${references.map((reference) => `${marker}{{${reference}}}\n`).join("")}${marker}`;
  const result = yield* run("read", ["inject"], env, template);
  if (result.exitCode !== 0) {
    const errorType = referenceErrorType(result.stderr);
    if (errorType === undefined) {
      return yield* notLoggedIn(result.stderr)
        ? new ProtonPassNotLoggedInError()
        : new ProtonPassCliError({ operation: "read", exitCode: result.exitCode });
    }
    // `Failed to fetch secret for <reference>` or, for a malformed one, its template line.
    for (const message of messagesOf(result.stderr)) {
      const fetched = /^Failed to fetch secret for (.+)$/.exec(message)?.[1];
      const line = /^line (\d+): /.exec(message)?.[1];
      const configKey = keyOf.get(fetched ?? references[Number(line) - 1] ?? "");
      if (configKey !== undefined) {
        return yield* new ProtonPassReferenceError({ configKey, errorType });
      }
    }
    return undefined;
  }
  const parts = result.stdout.split(marker);
  if (parts.length !== references.length + 2 || parts[0] !== "") return undefined;
  for (const [index, reference] of references.entries()) {
    const framed = parts[index + 1];
    if (!framed.endsWith("\n")) return undefined;
    values.set(reference, framed.slice(0, -1));
  }
  return values;
});

/**
 * Resolve `pass://vault/item/field` references keyed by their config keys.
 * Each distinct reference is read once; if any fails, nothing is returned.
 */
export const resolveReferences = Effect.fn("proton-pass.resolveReferences")(function* (
  references: Readonly<Record<string, string>>,
  credentials: ProtonPassResolvedCredentials,
) {
  const keyOf = new Map<string, string>();
  for (const [configKey, reference] of Object.entries(references)) {
    if (!hasField(reference)) {
      return yield* new ProtonPassReferenceError({ configKey, errorType: "parsing" });
    }
    if (!keyOf.has(reference)) keyOf.set(reference, configKey);
  }
  const env = yield* sessionEnv(credentials);
  const batch = (yield* supportsInject(env)) ? [...keyOf.keys()].filter(fitsTemplate) : [];
  const values = (yield* injectReferences(batch, keyOf, env)) ?? new Map<string, string>();
  yield* Effect.forEach(
    [...keyOf].filter(([reference]) => !values.has(reference)),
    ([reference, configKey]) =>
      Effect.gen(function* () {
        const result = yield* run("read", ["item", "view", reference], env);
        if (result.exitCode !== 0) {
          return yield* readError(
            result,
            (errorType) => new ProtonPassReferenceError({ configKey, errorType }),
          );
        }
        values.set(reference, stripTrailingNewline(result.stdout));
      }),
    { concurrency: READ_CONCURRENCY, discard: true },
  );
  const loaded: Record<string, string> = Object.create(null);
  for (const [configKey, reference] of Object.entries(references)) {
    loaded[configKey] = values.get(reference)!;
  }
  return loaded;
}, Effect.scoped);

interface ItemField {
  readonly name: string;
  readonly content: Readonly<Record<string, unknown>>;
}

interface ItemView {
  readonly item: {
    readonly content: {
      readonly content: Readonly<Record<string, unknown>>;
      readonly extra_fields?: ReadonlyArray<ItemField>;
    };
  };
}

/**
 * Custom fields live in `extra_fields`, in a variant's `sections` (custom
 * items) and, for identities, in `extra_*_details` and `extra_sections`.
 */
const fieldsOf = (view: ItemView): ReadonlyArray<ItemField> => {
  const fields: ItemField[] = [...(view.item.content.extra_fields ?? [])];
  for (const variant of Object.values(view.item.content.content)) {
    if (!Predicate.isObject(variant)) continue;
    for (const [key, value] of Object.entries(variant)) {
      if (!Array.isArray(value)) continue;
      if (/^extra_\w+_details$/.test(key)) {
        fields.push(...(value as ReadonlyArray<ItemField>));
      } else if (key === "sections" || key === "extra_sections") {
        for (const section of value as ReadonlyArray<{ section_fields?: ItemField[] }>) {
          fields.push(...(section.section_fields ?? []));
        }
      }
    }
  }
  return fields;
};

/** Text and hidden fields only: TOTP seeds and timestamps are not config. */
const textValue = (field: ItemField) => {
  const value = field.content.Text ?? field.content.Hidden;
  return Predicate.isString(value) ? value : undefined;
};

/**
 * Read every text and hidden custom field of one item, under its field name.
 * Fields in sections are included without their section prefix.
 */
export const readItem = Effect.fn("proton-pass.readItem")(function* (
  source: { readonly vault: string; readonly item: string },
  credentials: ProtonPassResolvedCredentials,
) {
  const env = yield* sessionEnv(credentials);
  const result = yield* run(
    "read",
    [
      "item",
      "view",
      // Names may hold `/`, `?`, `#` or `%`; the CLI percent-decodes each part.
      `pass://${encodeURIComponent(source.vault)}/${encodeURIComponent(source.item)}`,
      "--output",
      "json",
    ],
    env,
  );
  if (result.exitCode !== 0) {
    return yield* readError(
      result,
      (errorType) => new ProtonPassItemError({ ...source, errorType }),
    );
  }
  const view = yield* Effect.try({
    try: () => JSON.parse(result.stdout) as ItemView,
    catch: () => new ProtonPassCliError({ operation: "read" }),
  });
  const values: Record<string, string> = Object.create(null);
  for (const field of yield* Effect.try({
    try: () => fieldsOf(view),
    catch: () => new ProtonPassCliError({ operation: "read" }),
  })) {
    const value = textValue(field);
    if (value === undefined) continue;
    if (field.name in values) {
      return yield* new ProtonPassDuplicateFieldError({ item: source.item, field: field.name });
    }
    values[field.name] = value;
  }
  return values;
}, Effect.scoped);
