import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import { VaultError } from "./VaultError.ts";

export { VaultError } from "./VaultError.ts";

/**
 * A value encrypted under one subject's key. It names the subject and holds
 * the ciphertext. `decide`, `evolve` and views carry it and can't read it.
 */
export interface Sealed<A> {
  /** Whose key it is encrypted under, such as a customer id. */
  readonly subject: string;
  /** The ciphertext, or the value waiting to be sealed. */
  readonly box: string;
  /** The type of the value inside. Never set. */
  readonly "~sealed"?: A;
}

/** A sealed value as it is stored and sent. */
export const SealedJson = Schema.Struct({ subject: Schema.String, box: Schema.String });
export type SealedJson = typeof SealedJson.Type;

/** A field that holds a {@link Sealed} value of `S`. */
export type SealedSchema<S extends Schema.Top> = Schema.Codec<Sealed<S["Type"]>, SealedJson> & {
  /** The schema of the value inside. */
  readonly value: S;
  /**
   * A value to be sealed for `subject`. It is plain text until a command
   * carries it into the model, which seals it before anything is stored.
   */
  readonly plain: (subject: string, value: S["Type"]) => Sealed<S["Type"]>;
};

/** Any sealed field. */
export type AnySealed = SealedSchema<Schema.Top>;

const PLAIN = "plain.";
const CLEAR = "clear.";
/** The prefix of a box sealed with AES-256-GCM. @internal */
export const AES = "v1.";

/** Whether a sealed value is still plain text: made with `plain`, and not yet through a command. */
export const isPlain = (sealed: SealedJson): boolean => sealed.box.startsWith(PLAIN);

/**
 * A field whose value is encrypted under a key kept per subject. Deleting
 * the subject's key makes every copy unreadable, wherever it was stored.
 *
 * ### Declaring a sealed field
 * **Example:** A customer's name
 * ```typescript
 * import * as Domain from "@alchemy.run/domain";
 * import * as Schema from "effect/Schema";
 *
 * export const Name = Domain.Sealed(Schema.String);
 *
 * export class CustomerRegistered extends Domain.Event("CustomerRegistered", { name: Name }) {}
 * ```
 *
 * ### Sending a value to be sealed
 * A client sends the value with the subject it belongs to. The model seals
 * it when the command arrives, before anything is stored.
 *
 * **Example:** Registering a customer
 * ```typescript
 * yield* bank.RegisterCustomer({ customerId, name: Name.plain(customerId, "Sam") });
 * ```
 *
 * @primitive
 */
const SEALED_AST = Symbol.for("alchemy/Domain/Vault/Sealed");

const sealedAstCache = new WeakMap<SchemaAST.AST, boolean>();

/**
 * Whether values encoded by `ast` could contain a {@link SealedJson} object
 * anywhere in their JSON tree. Conservative: returns `true` for explicit
 * {@link make} schemas, structs with both `subject` and `box` fields, open
 * records/maps, `Unknown`/`Any`/`ObjectKeyword`, and unencoded declarations.
 * When `false`, runtime tree walks (`withoutSealed`, `settle`, `findPlain`)
 * can be skipped in O(1).
 *
 * @internal
 */
export const mayContainSealed = (ast: SchemaAST.AST, seen?: Set<SchemaAST.AST>): boolean => {
  const topLevel = seen === undefined;
  if (topLevel) {
    const cached = sealedAstCache.get(ast);
    if (cached !== undefined) return cached;
  }
  const active = seen ?? new Set<SchemaAST.AST>();
  const check = (node: SchemaAST.AST): boolean => mayContainSealed(node, active);
  let result: boolean;
  if ((ast.annotations as Record<PropertyKey, unknown> | undefined)?.[SEALED_AST] === true) {
    result = true;
  } else if (ast.encoding !== undefined && ast.encoding.length > 0) {
    result = check(ast.encoding[ast.encoding.length - 1]!.to);
  } else {
    switch (ast._tag) {
      case "Unknown":
      case "Any":
      case "ObjectKeyword":
      case "Declaration":
        result = true;
        break;
      case "Objects": {
        if (ast.indexSignatures.length > 0 || ast.propertySignatures.length === 0) {
          result = true;
          break;
        }
        let hasSubject = false;
        let hasBox = false;
        let nested = false;
        for (let i = 0; i < ast.propertySignatures.length; i++) {
          const prop = ast.propertySignatures[i]!;
          if (prop.name === "subject") hasSubject = true;
          else if (prop.name === "box") hasBox = true;
          if (!nested && check(prop.type)) nested = true;
        }
        result = (hasSubject && hasBox) || nested;
        break;
      }
      case "Arrays": {
        result = false;
        for (let i = 0; i < ast.elements.length; i++) {
          if (check(ast.elements[i]!)) {
            result = true;
            break;
          }
        }
        if (!result) {
          for (let i = 0; i < ast.rest.length; i++) {
            if (check(ast.rest[i]!)) {
              result = true;
              break;
            }
          }
        }
        break;
      }
      case "Union": {
        result = false;
        for (let i = 0; i < ast.types.length; i++) {
          if (check(ast.types[i]!)) {
            result = true;
            break;
          }
        }
        break;
      }
      case "Suspend": {
        if (active.has(ast)) return false;
        active.add(ast);
        result = check(ast.thunk());
        break;
      }
      default:
        result = false;
        break;
    }
  }
  if (topLevel) sealedAstCache.set(ast, result);
  return result;
};

export const make = <S extends Schema.Top>(value: S): SealedSchema<S> => {
  const json = Schema.toCodecJson(value as Schema.Top) as unknown as Schema.Codec<unknown, unknown>;
  // oxlint-disable-next-line effecttsgo/schema-sync -- `plain` builds a value in a client, where nothing is an Effect
  const encode = Schema.encodeUnknownSync(json);
  return Object.assign(SealedJson.annotate({ [SEALED_AST]: true }), {
    value,
    plain: (subject: string, plain: S["Type"]) => ({
      subject,
      box: PLAIN + JSON.stringify(encode(plain)),
    }),
  }) as unknown as SealedSchema<S>;
};

/**
 * A command carried a value to be sealed, and the model has no Vault. Nothing
 * was stored.
 */
export class VaultMissing extends Schema.TaggedError<VaultMissing>()("VaultMissing", {
  subject: Schema.String,
}) {
  override get message() {
    return `A value for ${this.subject} is waiting to be sealed, and the model has no Vault: provide Domain.VaultLive to the model's Layer`;
  }
}

/**
 * A value was to be sealed for a subject that was shredded. No key is made
 * for a shredded subject again, so nothing was sealed or stored.
 */
export class SubjectShredded extends Schema.TaggedError<SubjectShredded>()("SubjectShredded", {
  subject: Schema.String,
}) {
  override get message() {
    return `${this.subject} was shredded, and nothing is sealed for a shredded subject: shred with { reuse: true } when the subject may come back`;
  }
}

/** How {@link Vault} shreds a subject. */
export interface ShredOptions {
  /**
   * Let the subject be sealed for again. Its key and any record of an
   * earlier shred are removed, so the next seal makes a new key. What was
   * sealed before stays unreadable.
   * @default false
   */
  readonly reuse?: boolean;
}

/** A value reached the model's storage as plain text: it was made with `plain` outside a command. */
export class Unsealed extends Schema.TaggedError<Unsealed>()("Unsealed", {
  subject: Schema.String,
  event: Schema.String,
}) {
  override get message() {
    return `${this.event} holds a value for ${this.subject} that was never sealed: seal it with the Vault, or send it in a command`;
  }
}

/**
 * Seals values under a key per subject, opens them, and shreds a subject's
 * key so nothing sealed for them opens again.
 *
 * ### Opening a value
 * A value is opened where it is served, such as a query's handler. It is
 * `None` once its subject is shredded.
 *
 * **Example:** A query that returns a customer's name
 * ```typescript
 * export const CustomerNameLive = CustomerName.toLayer(
 *   Effect.gen(function* () {
 *     const vault = yield* Domain.Vault;
 *     const customers = yield* Customer;
 *     return Effect.fn(function* ({ customerId }) {
 *       const customer = yield* customers.get(customerId);
 *       const name = yield* vault.open(Name, customer.name).pipe(Effect.orDie);
 *       return { name: Option.getOrNull(name) };
 *     });
 *   }),
 * );
 * ```
 *
 * ### Shredding a subject
 * A shredded subject stays shredded. Sealing for it again fails with
 * `SubjectShredded`, so a command that arrives after the erasure stores
 * nothing.
 *
 * **Example:** Forget a customer
 * ```typescript
 * const vault = yield* Domain.Vault;
 * yield* vault.shred(customerId);
 * ```
 *
 * **Example:** Forget a subject that may come back under the same id
 * ```typescript
 * const vault = yield* Domain.Vault;
 * yield* vault.shred(customerId, { reuse: true });
 * ```
 */
export class Vault extends Context.Service<
  Vault,
  {
    /**
     * Encrypt a value under the subject's key, making the key if the subject
     * has none. It fails with `SubjectShredded` for a shredded subject.
     */
    readonly seal: <S extends Schema.Top>(
      sealed: SealedSchema<S>,
      subject: string,
      value: S["Type"],
    ) => Effect.Effect<Sealed<S["Type"]>, VaultError | SubjectShredded>;
    /** The value inside, or `None` once its subject's key is shredded. */
    readonly open: <S extends Schema.Top>(
      sealed: SealedSchema<S>,
      value: Sealed<S["Type"]>,
    ) => Effect.Effect<Option.Option<S["Type"]>, VaultError>;
    /**
     * Destroy the subject's key, for good. Everything sealed for them stays
     * where it is, unreadable, and nothing is sealed for them again.
     */
    readonly shred: (subject: string, options?: ShredOptions) => Effect.Effect<void, VaultError>;
    /** Seal a value made with `plain`; one already sealed is returned as it is. @internal */
    readonly settle: (
      sealed: SealedJson,
    ) => Effect.Effect<SealedJson, VaultError | SubjectShredded>;
  }
>()("alchemy/Domain/Vault") {}

const vaultCodecCache = new WeakMap<Schema.Top, Schema.Codec<unknown, string>>();

const vaultCodecOf = (schema: Schema.Top): Schema.Codec<unknown, string> => {
  let cached = vaultCodecCache.get(schema);
  if (cached === undefined) {
    cached = Schema.toCodecJson(schema).pipe(Schema.fromJsonString) as unknown as Schema.Codec<
      unknown,
      string
    >;
    vaultCodecCache.set(schema, cached);
  }
  return cached;
};

/** The schema-aware half of a Vault, over what encrypts and decrypts text. @internal */
export const vaultOver = (text: {
  readonly seal: (
    subject: string,
    plain: string,
  ) => Effect.Effect<string, VaultError | SubjectShredded>;
  readonly open: (subject: string, box: string) => Effect.Effect<Option.Option<string>, VaultError>;
  readonly shred: (subject: string, options?: ShredOptions) => Effect.Effect<void, VaultError>;
}): Vault["Service"] => {
  const invalid = (subject: string) => () =>
    VaultError.make({ subject, reason: "the value does not match its schema" });
  return {
    seal: Effect.fnUntraced(function* (sealed, subject, value) {
      const plain = yield* Schema.encodeUnknownEffect(vaultCodecOf(sealed.value))(value).pipe(
        Effect.mapError(invalid(subject)),
      );
      return { subject, box: yield* text.seal(subject, plain) };
    }),
    open: Effect.fnUntraced(function* (sealed, value) {
      const plain = value.box.startsWith(PLAIN)
        ? Option.some(value.box.slice(PLAIN.length))
        : yield* text.open(value.subject, value.box);
      if (Option.isNone(plain)) return Option.none();
      return Option.some(
        yield* Schema.decodeEffect(vaultCodecOf(sealed.value))(plain.value).pipe(
          Effect.mapError(invalid(value.subject)),
        ),
      );
    }),
    shred: text.shred,
    settle: Effect.fnUntraced(function* (sealed) {
      if (!sealed.box.startsWith(PLAIN)) return sealed;
      return {
        subject: sealed.subject,
        box: yield* text.seal(sealed.subject, sealed.box.slice(PLAIN.length)),
      };
    }),
  };
};

/**
 * A sealed value as {@link VaultTest} seals it, for a story to expect.
 *
 * **Example:** The event a registration records
 * ```typescript
 * Story.then(sam, new CustomerRegistered({ name: Domain.sealedInTest(Name, sam.id, "Sam") }));
 * ```
 */
export const sealedInTest = <S extends Schema.Top>(
  sealed: SealedSchema<S>,
  subject: string,
  value: S["Type"],
): Sealed<S["Type"]> => ({
  subject,
  box: CLEAR + sealed.plain(subject, value).box.slice(PLAIN.length),
});

/**
 * A Vault for stories. It encrypts nothing, so the same value always seals
 * to the same box and a story can expect it with {@link sealedInTest}. A
 * shredded subject's values no longer open, and nothing is sealed for it
 * again.
 */
export const VaultTest: Layer.Layer<Vault> = Layer.sync(Vault, () => {
  const shredded = new Set<string>();
  // How many times a subject was shredded for reuse: boxes from before no longer open.
  const reuses = new Map<string, number>();
  const prefixOf = (subject: string) => {
    const reused = reuses.get(subject) ?? 0;
    return reused === 0 ? CLEAR : `clear${reused}.`;
  };
  return vaultOver({
    seal: (subject, plain) =>
      shredded.has(subject)
        ? Effect.fail(SubjectShredded.make({ subject }))
        : Effect.succeed(prefixOf(subject) + plain),
    open: (subject, box) => {
      if (!/^clear\d*\./.test(box)) {
        return Effect.fail(
          VaultError.make({ subject, reason: "the box was not sealed by the test vault" }),
        );
      }
      const prefix = prefixOf(subject);
      return Effect.succeed(
        shredded.has(subject) || !box.startsWith(prefix)
          ? Option.none()
          : Option.some(box.slice(prefix.length)),
      );
    },
    shred: (subject, options) =>
      Effect.sync(() => {
        if (options?.reuse === true) {
          shredded.delete(subject);
          reuses.set(subject, (reuses.get(subject) ?? 0) + 1);
        } else {
          shredded.add(subject);
        }
      }),
  });
});

const isSealedJson = (value: object): value is SealedJson => {
  if (
    typeof (value as SealedJson).subject !== "string" ||
    typeof (value as SealedJson).box !== "string"
  ) {
    return false;
  }
  let count = 0;
  for (const key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key) && ++count > 2) return false;
  }
  return count === 2;
};

/** The first value in `json` still waiting to be sealed, if any. @internal */
export const findPlain = (json: unknown): SealedJson | undefined => {
  if (typeof json !== "object" || json === null) return undefined;
  if (Array.isArray(json)) {
    for (let i = 0; i < json.length; i++) {
      const found = findPlain(json[i]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (isSealedJson(json)) return isPlain(json) ? json : undefined;
  const record = json as Record<string, unknown>;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const val = record[key];
    if (typeof val === "object" && val !== null) {
      const found = findPlain(val);
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

const hasSealed = (json: unknown): boolean => {
  if (typeof json !== "object" || json === null) return false;
  if (Array.isArray(json)) {
    for (let i = 0; i < json.length; i++) {
      if (hasSealed(json[i])) return true;
    }
    return false;
  }
  if (isSealedJson(json)) return true;
  const record = json as Record<string, unknown>;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const val = record[key];
    if (typeof val === "object" && val !== null && hasSealed(val)) return true;
  }
  return false;
};

/**
 * `json` with each sealed value, plain or sealed, replaced by its subject
 * alone: what a command's fingerprint may hash. Sealing uses a fresh IV
 * each time, and a hash of a plain value would outlive its subject's key.
 * @internal
 */
export const withoutSealed = (json: unknown): unknown => {
  if (!hasSealed(json)) return json;
  const strip = (value: unknown): unknown => {
    if (typeof value !== "object" || value === null) return value;
    if (Array.isArray(value)) return value.map(strip);
    if (isSealedJson(value)) return { sealed: value.subject };
    const out: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        out[key] = strip(record[key]);
      }
    }
    return out;
  };
  return strip(json);
};

/**
 * Seal every value in `json` that is waiting to be sealed. `json` itself is
 * returned when nothing in it is. @internal
 */
export const settle = (
  json: unknown,
  vault: Option.Option<Vault["Service"]>,
): Effect.Effect<unknown, VaultError | VaultMissing | SubjectShredded> =>
  Effect.gen(function* () {
    const first = findPlain(json);
    if (first === undefined) return json;
    if (Option.isNone(vault)) return yield* VaultMissing.make({ subject: first.subject });
    const settleAll = (value: unknown): Effect.Effect<unknown, VaultError | SubjectShredded> => {
      if (typeof value !== "object" || value === null) return Effect.succeed(value);
      if (isSealedJson(value)) return vault.value.settle(value);
      if (Array.isArray(value)) return Effect.forEach(value, settleAll);
      return Effect.map(
        Effect.forEach(Object.entries(value), ([key, inner]) =>
          Effect.map(settleAll(inner), (settled) => [key, settled] as const),
        ),
        Object.fromEntries,
      );
    };
    return yield* settleAll(json);
  });
