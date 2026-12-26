import { describe, expect, test } from "@alchemy.run/test";
import { StackContext } from "alchemy/StackContext";
import { bindingName, isHostResource } from "alchemy/Util/BindingName";
import * as Effect from "effect/Effect";
import { TestResource } from "../test.resources.ts";

const ref = (options?: { stack?: string; stage?: string }, id = "Content") =>
  Effect.runSync(TestResource.ref(id, options));

describe("bindingName", { tags: ["unit"] }, () => {
  test("is the logical id of a resource, and of a ref to this stack and stage", () => {
    expect(bindingName({ LogicalId: "Content" })).toBe("Content");
    expect(bindingName(ref())).toBe("Content");
  });

  test("names a ref after its stack and stage", () => {
    expect(bindingName(ref({ stage: "live" }))).toMatch(/^Content_live_[0-9a-f]{8}$/);
    expect(bindingName(ref({ stack: "Other", stage: "live" }))).toMatch(
      /^Content_Other_live_[0-9a-f]{8}$/,
    );
    expect(bindingName(ref({ stage: "pr-12" }))).toMatch(/^Content_pr_12_[0-9a-f]{8}$/);
  });

  test("is the same for equal refs, which the deploy and the host each make", () => {
    expect(bindingName(ref({ stage: "live" }))).toBe(bindingName(ref({ stage: "live" })));
  });

  test("tells apart refs whose parts join to the same text", () => {
    const names = [
      ref({ stage: "a-b" }),
      ref({ stage: "a_b" }),
      ref({ stack: "a_b" }),
      ref({ stack: "a", stage: "b" }),
      ref({ stage: "b" }, "Content_a"),
    ].map(bindingName);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("isHostResource", { tags: ["unit"] }, () => {
  const host = { FQN: "Content", LogicalId: "Content" };
  const isHost = (target: unknown) =>
    Effect.runSync(
      isHostResource(target, host).pipe(
        Effect.provideService(StackContext, {
          name: "app",
          stage: "dev",
          resources: {},
          bindings: {},
          actions: {},
        } as never),
      ),
    );

  test("is true for the host, its declaration and a ref to it", () => {
    expect(isHost(host)).toBe(true);
    expect(isHost({ LogicalId: "Content" })).toBe(true);
    expect(isHost(ref())).toBe(true);
    expect(isHost(ref({ stack: "app", stage: "dev" }))).toBe(true);
  });

  test("is false for the same logical id elsewhere", () => {
    expect(isHost({ FQN: "Site/Content", LogicalId: "Content" })).toBe(false);
    expect(isHost(ref({ stage: "live" }))).toBe(false);
    expect(isHost(ref({ stack: "other" }))).toBe(false);
  });
});
