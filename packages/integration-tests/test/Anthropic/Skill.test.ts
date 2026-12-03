import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as skills from "@distilled.cloud/anthropic/skills";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Anthropic.providers() });

const skillMd = (body: string) =>
  [
    "---",
    "name: house-style",
    "description: The company's writing style. Use when drafting customer-facing text.",
    "---",
    "",
    body,
  ].join("\n");

const skillExists = (skillId: string) =>
  skills.getSkill({ skill_id: skillId }).pipe(
    Effect.as(true),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

const versionsOf = (skillId: string) =>
  Stream.runCollect(skills.listSkillVersions.items({ skill_id: skillId })).pipe(
    Effect.map((versions) => Array.from(versions)),
  );

test.provider(
  "upload a skill from a directory, version it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-anthropic-skill-" });
      yield* fs.makeDirectory(path.join(dir, "reference"));
      yield* fs.writeFileString(path.join(dir, "SKILL.md"), skillMd("Write in plain English."));
      yield* fs.writeFileString(path.join(dir, "reference", "words.md"), "Avoid: leverage.");

      const program = Effect.gen(function* () {
        return yield* Anthropic.Skill("HouseStyle", { dir });
      });

      const created = yield* stack.deploy(program);
      expect(created.skillId).toMatch(/^skill_/);
      const observed = yield* skills.getSkill({ skill_id: created.skillId });
      expect(observed.display_name).toBe(created.displayName);
      expect(observed.latest_version_id).toBe(created.latestVersion);
      const first = yield* versionsOf(created.skillId);
      expect(first.length).toBe(1);
      expect(first[0].name).toBe("house-style");

      // Unchanged files plan nothing.
      const plan = yield* stack.plan(program);
      expect(plan.resources.HouseStyle.action).toBe("noop");

      // A changed file uploads a new version of the same skill.
      yield* fs.writeFileString(
        path.join(dir, "reference", "words.md"),
        "Avoid: leverage, synergy.",
      );
      const updated = yield* stack.deploy(program);
      expect(updated.skillId).toBe(created.skillId);
      expect(updated.latestVersion).not.toBe(created.latestVersion);
      expect(updated.contentHash).not.toBe(created.contentHash);
      expect((yield* versionsOf(created.skillId)).length).toBe(2);

      yield* stack.destroy();
      expect(yield* skillExists(created.skillId)).toBe(false);
    }),
  { tags: ["provider:anthropic", "provider:anthropic:skill", "live"], timeout: 120_000 },
);

test.provider(
  "inline files, and a new display name replaces the skill",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (displayName: string) =>
        Effect.gen(function* () {
          const skill = yield* Anthropic.Skill("Inline", {
            displayName,
            files: { "SKILL.md": skillMd("Prefer short sentences.") },
          });
          const agent = yield* Anthropic.Agent("Writer", {
            model: "claude-haiku-4-5",
            skills: [{ type: "custom", skillId: skill.skillId }],
          });
          return { skill, agent };
        });

      const created = yield* stack.deploy(program(`${stack.stage}-inline-a`));
      expect(created.skill.displayName).toBe(`${stack.stage}-inline-a`);

      const replaced = yield* stack.deploy(program(`${stack.stage}-inline-b`));
      expect(replaced.skill.skillId).not.toBe(created.skill.skillId);
      expect(replaced.agent.agentId).toBe(created.agent.agentId);
      expect(yield* skillExists(created.skill.skillId)).toBe(false);

      yield* stack.destroy();
      expect(yield* skillExists(replaced.skill.skillId)).toBe(false);
    }),
  { tags: ["provider:anthropic", "provider:anthropic:skill", "live"], timeout: 120_000 },
);
