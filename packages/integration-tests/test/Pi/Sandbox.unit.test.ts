import type { SandboxHandle } from "@alchemy.run/ai/Sandbox";
import manifest from "@alchemy.run/pi/package.json" with { type: "json" };
import { makeEnvFor } from "@alchemy.run/pi/Sandbox";
import { describe, expect, it } from "@alchemy.run/test";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";

describe("Pi sandbox", { tags: ["unit", "provider:pi"] }, () => {
  it.effect("installs the matching daemon once per sandbox after a failed attempt", () =>
    Effect.gen(function* () {
      const installs: string[] = [];
      const sandbox: SandboxHandle = {
        exec: (command) =>
          Effect.sync(() => {
            installs.push(typeof command === "string" ? command : command.join(" "));
            return { exitCode: installs.length === 1 ? 1 : 0 };
          }),
        start: () => Effect.die("An explicit cwd needs no daemon until the first operation"),
      };
      const open = makeEnvFor({
        open: () => Effect.succeed(sandbox),
        suspend: () => Effect.void,
        remove: () => Effect.void,
      });
      const target = {
        instanceId: "test",
        conversationId: ROOT_CONVERSATION_ID,
        cwd: "/workspace",
        read: { snapshot: async () => undefined, snapshotAsOf: async () => undefined },
      };
      expect((yield* Effect.flip(open(target))).message).toContain("pi-env install exited 1");
      expect((yield* open(target)).cwd).toBe("/workspace");
      expect((yield* open({ ...target, cwd: "/other" })).cwd).toBe("/other");
      expect(installs).toHaveLength(2);
      const version = manifest.dependencies["@earendil-works/pi-env"];
      expect(installs[1]).toContain(
        `https://registry.npmjs.org/@earendil-works/pi-env/-/pi-env-${version}.tgz`,
      );
      expect(installs[1]).toContain(`/tmp/alchemy-pi-env-${version}/pi-env`);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );
});
