import { describe, expect, test } from "@alchemy.run/test";
import { bindingName } from "alchemy/Util/BindingName";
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
