import { DEFAULT_ENGINE_IMAGE as AWS } from "@alchemy.run/rivet/AWS/Ec2ControlPlane";
import { DEFAULT_ENGINE_IMAGE as Docker } from "@alchemy.run/rivet/Docker/SwarmControlPlane";
import { DEFAULT_ENGINE_IMAGE as Fly } from "@alchemy.run/rivet/Fly/MachineControlPlane";
import { DEFAULT_ENGINE_IMAGE as GCP } from "@alchemy.run/rivet/GCP/ComputeEngineControlPlane";
import { DEFAULT_ENGINE_IMAGE as Hetzner } from "@alchemy.run/rivet/Hetzner/ServerControlPlane";
import { DEFAULT_ENGINE_IMAGE as Kubernetes } from "@alchemy.run/rivet/Kubernetes/StatefulSetControlPlane";
import { DEFAULT_ENGINE_IMAGE as Railway } from "@alchemy.run/rivet/Railway/ServiceControlPlane";
import { describe, expect, it } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const images = { AWS, Docker, Fly, GCP, Hetzner, Kubernetes, Railway };

const readJson = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return JSON.parse(yield* fs.readFileString(file)) as {
      version: string;
      dependencies?: Record<string, string>;
    };
  });

describe("Rivet engine image", { tags: ["provider:rivet", "unit"] }, () => {
  it.effect("every control plane defaults to one image, pinned by digest", () =>
    Effect.sync(() => {
      for (const [host, image] of Object.entries(images)) {
        expect({ host, image }).toEqual({ host, image: GCP });
      }
      expect(GCP).toMatch(/^rivetdev\/engine:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
    }),
  );

  it.effect("the engine is the release of the rivetkit the package depends on", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const rivet = path.dirname(
        path
          .dirname(yield* Effect.sync(() => import.meta.resolve("@alchemy.run/rivet")))
          .replace(/^file:\/\//, ""),
      );
      const engine = GCP.slice("rivetdev/engine:".length).split("@")[0];
      // An exact version: a range lets installs pick a newer rivetkit, whose
      // nodes an older engine refuses.
      const manifest = yield* readJson(path.join(rivet, "package.json"));
      expect(manifest.dependencies?.rivetkit).toBe(engine);
      // And the one installed.
      const installed = yield* readJson(path.join(rivet, "node_modules/rivetkit/package.json"));
      expect(installed.version).toBe(engine);
    }).pipe(Effect.provide(PlatformServices)),
  );
});
