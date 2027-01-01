import { expect, test } from "bun:test";
import { mayPublish, tagsFor } from "../src/Registry/Handler.ts";

const policy = {
  packages: {
    "alchemy-run/alchemy": ["alchemy", "@alchemy.run/*", "@distilled.cloud/*"],
    "alchemy-run/distilled": ["@distilled.cloud/*"],
  },
};

const run = {
  repo: "alchemy-run/alchemy",
  runId: 1,
  attempt: 1,
  headSha: `abcdefg${"0".repeat(33)}`,
  headBranch: "feature",
  headRepo: "alchemy-run/alchemy",
  pr: 4630,
};

test("a fork run on another repository gets a tag that repository already uses", () => {
  const fork = {
    ...run,
    repo: "alchemy-run/distilled",
    headSha: `abcdefg${"f".repeat(33)}`,
    headRepo: "attacker/distilled",
  };
  expect(tagsFor(fork)).toEqual(["pr:4630:abcdefg"]);
  expect(tagsFor(run)).toContain("pr:4630:abcdefg");
});

test("a repository publishes only the packages the policy lists for it", () => {
  expect(mayPublish(policy, "alchemy-run/distilled", "@distilled.cloud/core")).toBe(true);
  expect(mayPublish(policy, "alchemy-run/distilled", "alchemy")).toBe(false);
  expect(mayPublish(policy, "alchemy-run/distilled", "@alchemy.run/aws")).toBe(false);
  expect(mayPublish(policy, "alchemy-run/distilled", "@distilled.cloud")).toBe(false);
  expect(mayPublish(policy, "alchemy-run/distilled", "@distilled.cloudx/core")).toBe(false);
  expect(mayPublish(policy, "alchemy-run/alchemy", "alchemy")).toBe(true);
  expect(mayPublish(policy, "alchemy-run/alchemy", "alchemy-evil")).toBe(false);
  expect(mayPublish(policy, "alchemy-run/alchemy", "@alchemy.run/aws")).toBe(true);
  expect(mayPublish(policy, "alchemy-run/alchemy", "@distilled.cloud/core")).toBe(true);
});

test("a repository without an entry publishes any package", () => {
  expect(mayPublish({}, "alchemy-run/distilled", "alchemy")).toBe(true);
  expect(mayPublish(policy, "acme/sdk", "alchemy")).toBe(true);
});
