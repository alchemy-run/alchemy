import type * as skills from "@distilled.cloud/anthropic/skills";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as Stream from "effect/Stream";
import type { Skill } from "./Skill.ts";

/** A skill as the API reports it. */
export type SkillInfo = skills.Skill;
/** One uploaded version of a skill: its name and description from `SKILL.md`. */
export type SkillVersionInfo = skills.SkillVersion;

/** Read one skill and its versions. */
export interface SkillClient {
  /** The skill, with the id of its latest version. */
  get(): Effect.Effect<SkillInfo, skills.GetSkillError, RuntimeContext>;
  /** Every version of the skill, newest first, read page by page as the stream is pulled. */
  versions(): Stream.Stream<SkillVersionInfo, skills.ListSkillVersionsError, RuntimeContext>;
  /** One version by id, or `undefined`. */
  version(
    version: string,
  ): Effect.Effect<SkillVersionInfo | undefined, skills.GetSkillVersionError, RuntimeContext>;
  /** A version's files as a zip archive, streamed as it arrives. */
  download(
    version: string,
  ): Stream.Stream<
    Uint8Array,
    skills.DownloadSkillVersionContentError | HttpClientError.HttpClientError,
    RuntimeContext
  >;
}

/**
 * Read a {@link Skill} from your own code: show which version agents get,
 * list its history, or download a version's files.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Reading a skill
 * **Example:** The version agents get by default
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const reports = yield* Anthropic.ReadSkill(Reports);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const skill = yield* reports.get();
 *         const latest = yield* reports.version(skill.latest_version_id);
 *         return yield* HttpServerResponse.json({ skill: skill.id, latest: latest?.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadSkillHttp)),
 * ) {}
 * ```
 *
 * **Example:** Download a version's files
 * ```typescript
 * const zip = yield* reports.download(skill.latest_version_id).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Skill
 */
export interface ReadSkill extends Binding.Service<
  ReadSkill,
  "Anthropic.ReadSkill",
  (skill: Skill) => Effect.Effect<SkillClient>
> {}

export const ReadSkill = Binding.Service<ReadSkill>("Anthropic.ReadSkill");
