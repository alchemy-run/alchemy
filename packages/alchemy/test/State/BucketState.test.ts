import { describe, expect, test } from "@alchemy.run/test";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Output from "@/Output.ts";
import { ref as makeRef } from "@/Ref.ts";
import type { ResourceLike } from "@/Resource.ts";
import { StackContext } from "@/StackContext.ts";
import { Stage } from "@/Stage.ts";
import { makeBucketState, type BucketObjects } from "@/State/BucketState.ts";
import { ReadOnlyStateAccess, State } from "@/State/State.ts";

/** A bucket held in memory, with versioned conditional writes. */
const memoryObjects = (): BucketObjects => {
  const objects = new Map<string, { text: string; version: string }>();
  let next = 0;
  return {
    listKeys: (prefix) =>
      Effect.sync(() => [...objects.keys()].filter((key) => key.startsWith(prefix))),
    listChildren: () => Effect.succeed([]),
    read: (key) => Effect.sync(() => objects.get(key)),
    write: (key, text, condition) =>
      Effect.sync(() => {
        const existing = objects.get(key);
        if (condition && "ifAbsent" in condition && existing) return undefined;
        if (condition && "ifVersion" in condition && existing?.version !== condition.ifVersion) {
          return undefined;
        }
        const version = String(++next);
        objects.set(key, { text, version });
        return version;
      }),
    delete: (key, ifVersion) =>
      Effect.sync(() => {
        if (ifVersion === undefined || objects.get(key)?.version === ifVersion) objects.delete(key);
      }),
    deleteMany: (keys) => Effect.sync(() => keys.forEach((key) => objects.delete(key))),
  };
};

describe("BucketState lease", { tags: ["unit", "local"] }, () => {
  test("names an earlier open build in the same process as the holder", async () => {
    const objects = Effect.succeed(memoryObjects());
    const open = makeBucketState({ id: "memory", label: "memory", objects });
    const request = { stack: "app", stage: "prod" };

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* open;
        const second = yield* open;
        yield* first.list(request);
        return yield* Effect.exit(second.list(request));
      }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto)),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(String(Exit.isFailure(exit) ? exit.cause : "")).toContain(
      "another deploy holds the memory state lock 'app/prod': this process holds it",
    );
  });

  test("a read-only store reads a stage another store holds, and refuses writes", async () => {
    const objects = Effect.succeed(memoryObjects());
    const request = { stack: "app", stage: "prod" };
    const value = { id: "Bucket" } as never;

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const deploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        yield* deploy.set({ ...request, fqn: "Bucket", value });
        const plan = yield* Effect.provide(
          makeBucketState({ id: "memory", label: "memory", objects }),
          ReadOnlyStateAccess,
        );
        return {
          listed: yield* plan.list(request),
          read: yield* plan.get({ ...request, fqn: "Bucket" }),
          write: yield* Effect.exit(plan.set({ ...request, fqn: "Other", value })),
        };
      }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto)),
    );

    expect(result.listed).toEqual(["Bucket"]);
    expect(result.read).toEqual({ id: "Bucket" });
    expect(String(Exit.isFailure(result.write) ? result.write.cause : "")).toContain(
      "the memory state store is read-only in this run",
    );
  });
});

describe("BucketState refs to another stage", { tags: ["unit", "local"] }, () => {
  test("a deploy reads another stage's output while that stage is being deployed", async () => {
    const objects = Effect.succeed(memoryObjects());
    const prod = { stack: "app", stage: "prod" };

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const prodDeploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        yield* prodDeploy.setOutput({ ...prod, value: { url: "https://prod" } });
        const devDeploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        const ref = yield* Output.stackRef<{ url: string }>("app", { stage: "prod" });
        return yield* Output.evaluate(ref, {}).pipe(
          Effect.provideService(State, Effect.succeed(devDeploy)),
          Effect.provideService(Stage, "dev"),
          Effect.exit,
        );
      }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto)),
    );

    expect(result).toEqual(Exit.succeed({ url: "https://prod" }));
  });

  test("a deploy reads another stage's resource while that stage is being deployed", async () => {
    const objects = Effect.succeed(memoryObjects());
    const prod = { stack: "app", stage: "prod" };

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const prodDeploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        yield* prodDeploy.set({
          ...prod,
          fqn: "Queue",
          value: { attr: { url: "https://queue" } } as never,
        });
        const devDeploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        const ref = makeRef<ResourceLike>("Queue", { stack: "app", stage: "prod" });
        return yield* Output.evaluate(Output.of(ref), {}).pipe(
          Effect.provideService(State, Effect.succeed(devDeploy)),
          Effect.provideService(Stage, "dev"),
          Effect.provideService(StackContext, { name: "app" } as never),
          Effect.exit,
        );
      }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto)),
    );

    expect(result).toEqual(Exit.succeed({ url: "https://queue" }));
  });

  test("reading another stage's output leaves that stage free to deploy", async () => {
    const objects = Effect.succeed(memoryObjects());
    const prod = { stack: "app", stage: "prod" };

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const seed = yield* makeBucketState({ id: "memory", label: "memory", objects });
            yield* seed.setOutput({ ...prod, value: { url: "https://prod" } });
          }),
        );
        const devDeploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        const ref = yield* Output.stackRef<{ url: string }>("app", { stage: "prod" });
        yield* Output.evaluate(ref, {}).pipe(
          Effect.provideService(State, Effect.succeed(devDeploy)),
          Effect.provideService(Stage, "dev"),
        );
        const prodDeploy = yield* makeBucketState({ id: "memory", label: "memory", objects });
        return yield* Effect.exit(prodDeploy.list(prod));
      }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto)),
    );

    expect(exit).toEqual(Exit.succeed([]));
  });
});
