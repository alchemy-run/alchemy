import { describe, expect, test } from "@alchemy.run/test";
import { isHostResource, isResource, isResourceDeclaration } from "alchemy/Resource";
import { StackContext } from "alchemy/StackContext";
import * as Effect from "effect/Effect";
import { TestResource } from "./test.resources.ts";

const ref = (options?: { stack?: string; stage?: string }) =>
  Effect.runSync(TestResource.ref("Content", options));

describe("isResourceDeclaration", { tags: ["unit"] }, () => {
  test("is true only before the resource is yielded", () => {
    const registered = { Type: "Test.TestResource", FQN: "Content", LogicalId: "Content" };
    expect(isResourceDeclaration({ LogicalId: "Content" })).toBe(true);
    expect(isResource(registered)).toBe(true);
    expect(isResourceDeclaration(registered)).toBe(false);
    expect(isResourceDeclaration(ref())).toBe(false);
  });
});

describe("isHostResource", { tags: ["unit"] }, () => {
  const resource = (FQN: string) => ({ Type: "Test.TestResource", FQN, LogicalId: "Content" });
  const host = resource("Content");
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

  test("is false for a value that isn't a resource", () => {
    expect(isHost(undefined)).toBe(false);
    expect(isHost("Content")).toBe(false);
    expect(isHost({ id: "Content" })).toBe(false);
  });

  test("is false for the same logical id elsewhere", () => {
    expect(isHost(resource("Site/Content"))).toBe(false);
    expect(isHost(ref({ stage: "live" }))).toBe(false);
    expect(isHost(ref({ stack: "other" }))).toBe(false);
  });
});
