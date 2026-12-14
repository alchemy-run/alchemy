import { assert, expect } from "@alchemy.run/test";
import type { ScratchStack } from "@alchemy.run/test/Alchemy";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { isResourceState, State } from "alchemy/State/State";
import { makeSealingCodec, StateEncryption } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** A database's connection URI attributes. */
export type ConnectionUri = "connectionUri" | "publicConnectionUri";

const connectionUris: ReadonlyArray<ConnectionUri> = ["connectionUri", "publicConnectionUri"];

const addressOf = (stack: ScratchStack, fqn: string) => ({
  stack: stack.name,
  stage: stack.stage,
  fqn,
});

/** The state row the last deploy stored for `fqn`. */
export const readRow = Effect.fn(
  function* (stack: ScratchStack, fqn: string) {
    const state = yield* yield* State;
    const row = yield* state.get(addressOf(stack, fqn));
    assert(isResourceState(row) && row.attr !== undefined);
    return { state, row, attr: row.attr };
  },
  (effect, stack) => effect.pipe(Effect.provide(stack.state)),
);

/**
 * Check a database's row holds both URIs Redacted, so the row
 * passphraseEncryption would write doesn't carry the password in plaintext.
 * Assertions compare booleans, so a failure never prints the password.
 */
export const expectSealedRow = Effect.fn(function* (
  stack: ScratchStack,
  fqn: string,
  password: string,
) {
  const { row, attr } = yield* readRow(stack, fqn);
  expect(Redacted.isRedacted(attr.connectionUri)).toBe(true);
  expect(Redacted.isRedacted(attr.publicConnectionUri)).toBe(true);
  const sealed = yield* Effect.gen(function* () {
    return yield* makeSealingCodec(yield* StateEncryption).encode(addressOf(stack, fqn), row);
  }).pipe(Effect.provide(passphraseEncryption({ passphrase: Redacted.make("test") })));
  expect(sealed.includes(password)).toBe(false);
  expect(sealed).toContain(attr.serviceId);
});

/**
 * Rewrite a database's row as state from before the URIs were Redacted:
 * the named URIs go back to plain strings holding the password.
 */
export const writeLegacyRow = Effect.fn(function* (
  stack: ScratchStack,
  fqn: string,
  password: string,
  plain: ReadonlyArray<ConnectionUri>,
) {
  const { state, row, attr } = yield* readRow(stack, fqn);
  const legacy = { ...attr };
  for (const key of plain) {
    legacy[key] = Redacted.value(attr[key]);
  }
  yield* state.set({ ...addressOf(stack, fqn), value: { ...row, attr: legacy } });
  const { attr: written } = yield* readRow(stack, fqn);
  for (const key of connectionUris) {
    const isPlain = plain.includes(key);
    expect(Redacted.isRedacted(written[key])).toBe(!isPlain);
    if (isPlain) expect(String(written[key]).includes(password)).toBe(true);
  }
});

/** Drop the row for `fqn`, as when state was lost or the database made elsewhere. */
export const forgetRow = Effect.fn(function* (stack: ScratchStack, fqn: string) {
  const { state } = yield* readRow(stack, fqn);
  yield* state.delete(addressOf(stack, fqn));
});
