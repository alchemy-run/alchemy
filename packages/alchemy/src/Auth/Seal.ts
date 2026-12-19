import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

/**
 * Sealed documents: AES-256-GCM over the whole document, keyed by the
 * profile key (32 bytes). Sealing protects profiles at rest, from `cat`,
 * backups, dotfile sync, screen shares and agents reading files. It does not
 * protect them from code running with the user's permissions, which can ask
 * the coordinator like alchemy does.
 *
 * ```json
 * { "format": "alchemy.sealed/v1", "kid": "…", "iv": "…", "ct": "…" }
 * ```
 *
 * `kid` names the key (a hash prefix), so a document sealed with another key
 * is recognised and left alone rather than read as corrupt.
 */
export const SEALED_FORMAT = "alchemy.sealed/v1";
const SEALED_PREFIX = "alchemy.sealed/";
const AAD = new TextEncoder().encode(SEALED_FORMAT);

export class SealError extends Data.TaggedError("SealError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface ProfileKey {
  /** A short, stable name for the key: the first 8 bytes of its SHA-256, in hex. */
  readonly kid: string;
  readonly bytes: Uint8Array;
  readonly crypto: CryptoKey;
}

const subtle = () => globalThis.crypto.subtle;

const tryCrypto = <A>(message: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new SealError({ message, cause }) });

export const KEY_LENGTH = 32;

/** Build a {@link ProfileKey} from its 32 bytes. */
export const importKey = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    if (bytes.length !== KEY_LENGTH) {
      return yield* new SealError({
        message: `A profile key is ${KEY_LENGTH} bytes, got ${bytes.length}.`,
      });
    }
    const digest = yield* tryCrypto("Could not hash the profile key", () =>
      subtle().digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
    );
    const kid = Buffer.from(digest).subarray(0, 8).toString("hex");
    const crypto = yield* tryCrypto("Could not import the profile key", () =>
      subtle().importKey("raw", bytes as Uint8Array<ArrayBuffer>, "AES-GCM", false, [
        "encrypt",
        "decrypt",
      ]),
    );
    return { kid, bytes, crypto } satisfies ProfileKey;
  });

/** 32 random bytes. */
export const generateKeyBytes = Effect.sync(() =>
  globalThis.crypto.getRandomValues(new Uint8Array(KEY_LENGTH)),
);

/** The key as stored: 64 hex characters. */
export const encodeKey = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** A stored key: 64 hex characters, or base64 of 32 bytes. Whitespace is ignored. */
export const decodeKey = (text: string): Effect.Effect<Uint8Array, SealError> => {
  const trimmed = text.trim();
  const bytes = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : /^[A-Za-z0-9+/_-]{43}=?$/.test(trimmed)
      ? Buffer.from(trimmed, "base64")
      : undefined;
  return bytes?.length === KEY_LENGTH
    ? Effect.succeed(new Uint8Array(bytes))
    : Effect.fail(
        new SealError({ message: "A profile key is 64 hex characters or base64 of 32 bytes." }),
      );
};

interface Envelope {
  readonly format: string;
  readonly kid?: unknown;
  readonly iv?: unknown;
  readonly ct?: unknown;
}

/**
 * What a stored document is: `plain` text (any document alchemy wrote before
 * sealing), a `sealed` envelope this version reads, or `unknown`, an envelope
 * of a newer format.
 */
export const classify = (
  text: string,
):
  | { readonly _tag: "plain" }
  | { readonly _tag: "sealed"; readonly envelope: Envelope }
  | { readonly _tag: "unknown"; readonly format: string } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { _tag: "plain" };
  }
  if (
    !Predicate.isObject(parsed) ||
    !Predicate.hasProperty(parsed, "format") ||
    typeof parsed.format !== "string" ||
    !parsed.format.startsWith(SEALED_PREFIX)
  ) {
    return { _tag: "plain" };
  }
  return parsed.format === SEALED_FORMAT
    ? { _tag: "sealed", envelope: parsed as Envelope }
    : { _tag: "unknown", format: parsed.format };
};

/** The key id a sealed envelope names. */
export const envelopeKid = (envelope: Envelope): string | undefined =>
  typeof envelope.kid === "string" ? envelope.kid : undefined;

export const seal = (key: ProfileKey, text: string) =>
  Effect.gen(function* () {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = yield* tryCrypto("Could not seal a profile document", () =>
      subtle().encrypt(
        { name: "AES-GCM", iv, additionalData: AAD },
        key.crypto,
        new TextEncoder().encode(text),
      ),
    );
    return JSON.stringify({
      format: SEALED_FORMAT,
      kid: key.kid,
      iv: Buffer.from(iv).toString("base64"),
      ct: Buffer.from(ct).toString("base64"),
    });
  });

export const unseal = (key: ProfileKey, envelope: Envelope) =>
  Effect.gen(function* () {
    if (typeof envelope.iv !== "string" || typeof envelope.ct !== "string") {
      return yield* new SealError({ message: "The sealed document is incomplete." });
    }
    const { iv, ct } = envelope;
    const plain = yield* tryCrypto("Could not unseal a profile document", () =>
      subtle().decrypt(
        { name: "AES-GCM", iv: Buffer.from(iv, "base64"), additionalData: AAD },
        key.crypto,
        Buffer.from(ct, "base64"),
      ),
    );
    return new TextDecoder().decode(plain);
  });
