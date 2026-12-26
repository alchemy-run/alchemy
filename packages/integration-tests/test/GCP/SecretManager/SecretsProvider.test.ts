import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";

const { test, deploy, destroy } = Test.make({ providers: GCP.providers() });

test.provider(
  "GCP.Secrets loads named, pinned and optional secrets into stack Config",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const seed = (latest: string, pinned: string) =>
        Effect.gen(function* () {
          const rotating = yield* GCP.SecretManager.Secret("Rotating", {
            value: Redacted.make(latest),
          });
          const pinnedSecret = yield* GCP.SecretManager.Secret("Pinned", {
            value: Redacted.make(pinned),
          });
          return { rotating, pinned: pinnedSecret };
        });
      const first = yield* stack.deploy(seed("latest-v1", "pinned-v1"));
      const pinnedVersion = Number(first.pinned.version!.split("/").pop());

      const consumer = (missingIsOptional: boolean) =>
        Alchemy.Stack(
          `${stack.name}-consumer`,
          {
            providers: GCP.providers(),
            state: Alchemy.localState(),
            secrets: [
              ConfigProvider.layerAdd(
                ConfigProvider.fromUnknown({ FALLBACK: "retained", MISSING: "earlier-value" }),
                { asPrimary: true },
              ),
              GCP.Secrets({
                secrets: {
                  LATEST: first.rotating.secretId,
                  PINNED: { secret: first.pinned.secretId, version: pinnedVersion },
                  MISSING: {
                    secret: `${first.rotating.secretId}-does-not-exist`,
                    optional: missingIsOptional,
                  },
                },
              }),
              Alchemy.Secrets.ProcessEnv({ disabled: true }),
            ],
          },
          Effect.gen(function* () {
            const latest = yield* Config.Redacted("LATEST");
            const pinned = yield* Config.Redacted("PINNED");
            // Never persist secret values as stack outputs.
            return {
              latestIsV1: Redacted.value(latest) === "latest-v1",
              latestIsV2: Redacted.value(latest) === "latest-v2",
              pinnedIsV1: Redacted.value(pinned) === "pinned-v1",
              missing: yield* Config.String("MISSING"),
              fallback: yield* Config.String("FALLBACK"),
            };
          }),
        );

      const loaded = yield* deploy(consumer(true), { stage: stack.stage });
      expect(loaded).toMatchObject({
        latestIsV1: true,
        pinnedIsV1: true,
        // An optional secret that can't be read leaves the earlier source's value.
        missing: "earlier-value",
        fallback: "retained",
      });

      // A new version reaches `latest`; a pinned version keeps its value.
      yield* stack.deploy(seed("latest-v2", "pinned-v2"));
      const reloaded = yield* deploy(consumer(true), { stage: stack.stage });
      expect(reloaded).toMatchObject({ latestIsV2: true, pinnedIsV1: true });

      // A required secret that can't be read fails the load and names it.
      const failed = yield* deploy(consumer(false), { stage: stack.stage }).pipe(Effect.exit);
      expect(Exit.isFailure(failed)).toBe(true);
      expect(String(Exit.isFailure(failed) ? failed.cause : "")).toContain(
        `${first.rotating.secretId}-does-not-exist`,
      );

      yield* destroy(consumer(true), { stage: stack.stage });
      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:secretmanager", "live"], timeout: 120_000 },
);
