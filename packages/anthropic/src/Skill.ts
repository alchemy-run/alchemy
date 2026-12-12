import * as skills from "@distilled.cloud/anthropic/skills";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { isGeneratedName, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** The skill's files have no `SKILL.md`, or its frontmatter has no `name`. */
export class SkillInvalid extends Data.TaggedError("Anthropic.SkillInvalid")<{
  readonly message: string;
}> {}

export interface SkillProps {
  /**
   * Human-readable label, up to 255 characters. If omitted, a unique name
   * is generated from the stack, stage and logical ID. The API cannot
   * rename a skill: changing it replaces the skill, which gets a new id.
   */
  displayName?: string;
  /**
   * A directory holding the skill: a `SKILL.md` with `name` and
   * `description` frontmatter, plus any scripts and reference files it
   * uses. Relative to where the deploy runs. Set this or `files`.
   */
  dir?: string;
  /**
   * The skill's files inline, by path relative to the skill's root. Must
   * include `SKILL.md`. Set this or `dir`.
   */
  files?: Record<string, string>;
}

export interface SkillAttributes {
  /** The skill's id (`skill_…`). Reference it from an agent's `skills`. */
  skillId: string;
  /** The skill's display name. */
  displayName: string;
  /** Id of the version agents get when they don't pin one. */
  latestVersion: string;
  /** SHA-256 of the files the latest version was built from. */
  contentHash: string;
}

/** Props for {@link Skill.lookup}: find a skill this stack doesn't manage by its id. */
export interface SkillLookup {
  /** The skill's id (`skill_…`). */
  skillId: string;
}

export interface Skill extends Resource<
  "Anthropic.Skill",
  SkillProps,
  SkillAttributes,
  never,
  Providers,
  SkillLookup
> {}

/**
 * A custom Agent Skill: a folder of instructions, scripts and reference
 * files that Claude loads only when a task calls for it. An agent lists the
 * skills it may use; the skill's `SKILL.md` frontmatter tells Claude when.
 *
 * Changing the files uploads a new version of the same skill. Agents that
 * reference the skill without a version pick it up in their next session.
 *
 * Skills carry no metadata, so Alchemy recognises the ones it created by
 * their generated display name. A skill with a `displayName` you chose,
 * found without prior state, is reported as unowned and taken over only
 * with `--adopt`.
 * @see https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview
 *
 * ### Creating a Skill
 * **Example:** From a directory
 * ```typescript
 * const reports = yield* Anthropic.Skill("Reports", {
 *   dir: "./skills/quarterly-report",
 * });
 * ```
 *
 * **Example:** Inline
 * ```typescript
 * const style = yield* Anthropic.Skill("HouseStyle", {
 *   files: {
 *     "SKILL.md": [
 *       "---",
 *       "name: house-style",
 *       "description: The company's writing style. Use when drafting any customer-facing text.",
 *       "---",
 *       "",
 *       "Write in plain English. Prefer short sentences. Never use exclamation marks.",
 *     ].join("\n"),
 *   },
 * });
 * ```
 *
 * ### Using a Skill in an agent
 * **Example:** Give an agent the skill
 * ```typescript
 * const reports = yield* Anthropic.Skill("Reports", { dir: "./skills/quarterly-report" });
 * const agent = yield* Anthropic.Agent("Analyst", {
 *   model: "claude-opus-5-5",
 *   tools: [{ type: "agent_toolset_20260401" }],
 *   skills: [{ type: "custom", skillId: reports.skillId }],
 * });
 * ```
 *
 * ### Looking up an existing skill
 * **Example:** Reference a skill uploaded in the Console
 * ```typescript
 * const skill = Anthropic.Skill.lookup({ skillId: "skill_01AbCdEfGhIjKlMnOpQrStUv" });
 * ```
 *
 * @resource
 * @product Skill
 */
export const Skill = Resource<Skill>("Anthropic.Skill");

interface SkillBundle {
  /** The upload: each file named by its path under the skill's folder. */
  readonly files: ReadonlyArray<File>;
  readonly contentHash: string;
}

const frontmatterName = (skillMd: string): string | undefined =>
  /^---\r?\n[\s\S]*?^name:[ \t]*["']?([^"'\r\n]+?)["']?[ \t]*$[\s\S]*?^---/m.exec(skillMd)?.[1];

/** The skill's files, read from `dir` or taken from `files`, and their hash. */
const loadBundle = Effect.fn(function* (props: SkillProps) {
  const contents: Array<readonly [string, Uint8Array]> = [];
  if (props.files !== undefined) {
    const encoder = new TextEncoder();
    for (const [name, content] of Object.entries(props.files)) {
      contents.push([name.replace(/^\.?\//, ""), encoder.encode(content)]);
    }
  } else if (props.dir !== undefined) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = yield* fs.readDirectory(props.dir, { recursive: true });
    for (const name of names) {
      const full = path.join(props.dir, name);
      const stat = yield* fs.stat(full);
      if (stat.type !== "File") continue;
      contents.push([name.split(path.sep).join("/"), yield* fs.readFile(full)]);
    }
  }
  contents.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const skillMd = contents.find(([name]) => name === "SKILL.md");
  if (skillMd === undefined) {
    return yield* new SkillInvalid({
      message:
        "A skill needs a SKILL.md at its root: set `dir` to a folder that has one, or add it to `files`.",
    });
  }
  const folder = frontmatterName(new TextDecoder().decode(skillMd[1]));
  if (folder === undefined) {
    return yield* new SkillInvalid({
      message: "SKILL.md must start with YAML frontmatter that has a `name` and a `description`.",
    });
  }

  const digests = yield* Effect.forEach(contents, ([name, bytes]) =>
    Effect.map(sha256(bytes), (digest) => `${name}:${digest}`),
  );
  return {
    files: contents.map(([name, bytes]) => new File([bytes as BlobPart], `${folder}/${name}`)),
    contentHash: yield* sha256(digests.join("\n")),
  } satisfies SkillBundle;
});

const toAttributes = (skill: skills.Skill, contentHash: string): SkillAttributes => ({
  skillId: skill.id,
  displayName: skill.display_name,
  latestVersion: skill.latest_version_id,
  contentHash,
});

/** A skill by id; `undefined` when it is gone. */
const observeSkill = (skillId: string) =>
  skills.getSkill({ skill_id: skillId }).pipe(
    Effect.map((skill): skills.Skill | undefined => skill),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** The custom skill with exactly this display name, if one exists. */
const findSkillNamed = (displayName: string) =>
  skills.listSkills.items({ source: "custom" }).pipe(
    Stream.filter((skill) => skill.display_name === displayName),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

export const SkillProvider = () =>
  Provider.effect(
    Skill,
    Effect.gen(function* () {
      return {
        stables: ["skillId", "displayName"],
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          if (output === undefined) return undefined;
          // A generated name stays what it was; only a chosen one can change.
          if (news.displayName !== undefined || olds?.displayName !== undefined) {
            const name = yield* physicalName(id, news.displayName, 255);
            if (name !== output.displayName) return { action: "replace" } as const;
          }
          const bundle = yield* loadBundle(news);
          if (bundle.contentHash !== output.contentHash) return { action: "update" } as const;
          return undefined;
        }),
        lookup: Effect.fn(function* ({ skillId }) {
          const skill = yield* observeSkill(skillId);
          return skill === undefined ? undefined : toAttributes(skill, "");
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          if (output !== undefined) {
            const skill = yield* observeSkill(output.skillId);
            return skill === undefined ? undefined : toAttributes(skill, output.contentHash);
          }
          const name = yield* physicalName(id, olds?.displayName, 255);
          const skill = yield* findSkillNamed(name);
          if (skill === undefined) return undefined;
          // No hash on record: the next reconcile uploads the declared files.
          const attrs = toAttributes(skill, "");
          return olds?.displayName === undefined && isGeneratedName(name) ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.displayName ?? (yield* physicalName(id, news.displayName, 255));
          const bundle = yield* loadBundle(news);

          // Observe — the id in state, else a skill under our name.
          const observed =
            output !== undefined
              ? yield* observeSkill(output.skillId)
              : yield* findSkillNamed(name);

          // Ensure — creating a skill uploads its first version.
          if (observed === undefined) {
            yield* session.note(`Creating skill ${name}...`);
            const created = yield* skills.createSkill({
              display_name: name,
              files: [...bundle.files],
            });
            return toAttributes(created, bundle.contentHash);
          }

          // Sync — a version's files can't be read back cheaply, so the
          // hash recorded with the version we uploaded stands for them. A
          // version uploaded elsewhere moves `latest_version_id`, and then
          // ours goes on top again.
          if (
            output?.contentHash === bundle.contentHash &&
            output.latestVersion === observed.latest_version_id
          ) {
            return toAttributes(observed, bundle.contentHash);
          }
          yield* session.note(`Uploading a new version of skill ${name}...`);
          yield* skills.createSkillVersion({
            skill_id: observed.id,
            files: [...bundle.files],
          });
          const updated = yield* skills.getSkill({
            skill_id: observed.id,
          });
          return toAttributes(updated, bundle.contentHash);
        }),
        // Deleting a skill deletes its versions.
        delete: Effect.fn(function* ({ output }) {
          yield* skills
            .deleteSkill({ skill_id: output.skillId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(skills.listSkills.items({ source: "custom" }));
          return Array.from(all)
            .filter((skill) => isGeneratedName(skill.display_name))
            .map((skill) => toAttributes(skill, ""));
        }),
      };
    }),
  );
