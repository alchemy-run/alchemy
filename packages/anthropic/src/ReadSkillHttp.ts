import * as skills from "@distilled.cloud/anthropic/skills";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { ReadSkill, type SkillClient } from "./ReadSkill.ts";
import type { Skill } from "./Skill.ts";

/**
 * HTTP implementation of {@link ReadSkill}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const reports = yield* Anthropic.ReadSkill(Reports);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadSkillHttp))
 * ```
 *
 * @layer
 * @product Skill
 * @provides Anthropic.ReadSkill
 */
export const ReadSkillHttp = Layer.succeed(
  ReadSkill,
  Effect.fn("Anthropic.ReadSkill")(function* (skill: Skill) {
    const auth = yield* bindAnthropic;
    const skillId = yield* (skill.skillId as Output.Output<string, never>).asEffect();
    const client: SkillClient = {
      get: () =>
        Effect.flatMap(skillId, (skill_id) => auth.authorize(skills.getSkill({ skill_id }))),
      versions: () =>
        Stream.unwrap(
          Effect.map(skillId, (skill_id) =>
            auth.authorizeStream(skills.listSkillVersions.items({ skill_id })),
          ),
        ),
      version: (version) =>
        Effect.flatMap(skillId, (skill_id) =>
          auth.authorize(skills.getSkillVersion({ skill_id, version })).pipe(
            Effect.map((found): skills.SkillVersion | undefined => found),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
        ),
      download: (version) =>
        Stream.unwrap(
          Effect.flatMap(skillId, (skill_id) =>
            auth
              .authorize(skills.downloadSkillVersionContent({ skill_id, version }))
              .pipe(Effect.map((response) => response.body)),
          ),
        ),
    };
    return client;
  }),
);
