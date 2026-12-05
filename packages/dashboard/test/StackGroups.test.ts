import { describe, expect, it } from "vitest";
import { stackTree } from "../ui/StackGroups.ts";

describe("the tree of the stack list", () => {
  it("groups by the first part, and keeps a stack without a slash or alone with its first part at the top", () => {
    expect(stackTree(["solo", "a/x", "b/only", "a/y/z"])).toEqual([
      { kind: "stack", stack: "solo", label: "solo" },
      {
        kind: "group",
        key: "a",
        label: "a",
        children: [
          { kind: "stack", stack: "a/x", label: "x" },
          { kind: "stack", stack: "a/y/z", label: "y/z" },
        ],
      },
      { kind: "stack", stack: "b/only", label: "b/only" },
    ]);
  });

  it("groups by the second part, with the stack that is exactly the two parts in it", () => {
    expect(stackTree(["a/r", "a/r/apps/one", "a/other/apps/x"])).toEqual([
      {
        kind: "group",
        key: "a",
        label: "a",
        children: [
          {
            kind: "group",
            key: "a/r",
            label: "r",
            children: [
              { kind: "stack", stack: "a/r", label: "r" },
              { kind: "stack", stack: "a/r/apps/one", label: "apps/one" },
            ],
          },
          { kind: "stack", stack: "a/other/apps/x", label: "other/apps/x" },
        ],
      },
    ]);
  });

  it("shows a group with only a group in it as one row", () => {
    expect(stackTree(["solo/one/a", "solo/one/b"])).toEqual([
      {
        kind: "group",
        key: "solo/one",
        label: "solo/one",
        children: [
          { kind: "stack", stack: "solo/one/a", label: "a" },
          { kind: "stack", stack: "solo/one/b", label: "b" },
        ],
      },
    ]);
  });

  it("keeps the order of the store, with a group in the place of its first member", () => {
    expect(stackTree(["b/s/1", "top", "a/x", "b/t", "b/s/2", "a/y"])).toEqual([
      {
        kind: "group",
        key: "b",
        label: "b",
        children: [
          {
            kind: "group",
            key: "b/s",
            label: "s",
            children: [
              { kind: "stack", stack: "b/s/1", label: "1" },
              { kind: "stack", stack: "b/s/2", label: "2" },
            ],
          },
          { kind: "stack", stack: "b/t", label: "t" },
        ],
      },
      { kind: "stack", stack: "top", label: "top" },
      {
        kind: "group",
        key: "a",
        label: "a",
        children: [
          { kind: "stack", stack: "a/x", label: "x" },
          { kind: "stack", stack: "a/y", label: "y" },
        ],
      },
    ]);
  });
});
