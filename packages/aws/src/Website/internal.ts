import { defaultProviderMode, remote } from "alchemy/ProviderMode";
import { Server, type ServerProps } from "alchemy/Website/Server";
import * as Effect from "effect/Effect";
import type { FrameworkSiteBaseProps } from "./FrameworkSite.ts";

export const frameworkSiteMode = Effect.fn(function* (dev: FrameworkSiteBaseProps["dev"]) {
  const local = (yield* defaultProviderMode) === "local";
  const preview = dev?.mode === "preview";
  return {
    useDevServer: local && !preview,
    dev: preview ? undefined : dev,
    build(props: ServerProps) {
      // Only the build needs the live Server provider. It runs the framework
      // toolchain on disk and leaves every AWS resource in the enclosing mode.
      const build = Server("Build", props);
      return local && preview ? build.pipe(remote()) : build;
    },
  };
});
