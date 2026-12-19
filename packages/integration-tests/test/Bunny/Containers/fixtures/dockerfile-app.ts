import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import path from "pathe";
import { Images, repository } from "./images.ts";

/** A build context with its own Dockerfile: busybox serving two files. */
export const dockerfileContext = path.resolve(import.meta.dirname, "dockerfile");

/** An application built from {@link dockerfileContext}, with `MESSAGE` as a build argument. */
export const dockerfileApp = (message: string) =>
  Effect.gen(function* () {
    const repo = yield* repository("dockerfile-app");
    return yield* Bunny.Containers.Application("DockerfileApp", {
      context: dockerfileContext,
      build: { args: { MESSAGE: message } },
      registry: Images,
      // Pushed with explicit credentials (ttl.sh takes any); the bundled
      // programs push with the machine's own Docker login instead.
      push: { repository: repo, username: "alchemy", password: Redacted.make("anonymous") },
      endpoints: { web: { port: 8080 } },
    });
  });
