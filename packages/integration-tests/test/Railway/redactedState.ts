import { assert, expect } from "@alchemy.run/test";
import type { ScratchStack } from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwayApi } from "@distilled.cloud/railway";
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

const createService = Query.fn(
  (input: {
    projectId: string;
    environmentId: string;
    name: string;
    image: string;
    variables: Record<string, string>;
  }) => ({
    id: RailwayApi.serviceCreate({
      input: {
        projectId: input.projectId,
        environmentId: input.environmentId,
        name: input.name,
        source: { image: input.image },
        variables: Redacted.make(input.variables),
      },
    }).id,
  }),
);

const createVolume = Query.fn(
  (input: { projectId: string; environmentId: string; serviceId: string; mountPath: string }) => ({
    id: RailwayApi.volumeCreate({ input }).id,
  }),
);

/**
 * Make a database the way someone outside the stack would: a service from
 * `image` with `variables`, and a volume at `mountPath`, straight through the
 * Railway API. Its name ends in a digit, so it never looks like one Alchemy
 * made and adopting it needs `adopt(true)`.
 */
export const createForeignDatabase = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  image: string;
  mountPath: string;
  variables: Record<string, string>;
}) {
  const name = `foreign-${input.environmentId.slice(0, 8)}-db1`;
  const service = yield* createService({
    projectId: input.projectId,
    environmentId: input.environmentId,
    name,
    image: input.image,
    variables: input.variables,
  });
  const volume = yield* createVolume({
    projectId: input.projectId,
    environmentId: input.environmentId,
    serviceId: service.id,
    mountPath: input.mountPath,
  });
  return { name, serviceId: service.id, volumeId: volume.id };
});
