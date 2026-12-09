import * as Effect from "effect/Effect";
import type { PullPolicy } from "../Image.ts";
import type { Transport } from "./host.ts";
import type { FileSpec, QuadletSection } from "./quadlet.ts";
import type { QuadletValue } from "./quadlet.ts";
import {
  authFileOf,
  makeStaged,
  readBuildSource,
  stageDirOf,
  type BuildSource,
  type ReadBuildSource,
  type RegistryAuth,
  type StageFile,
} from "./stage.ts";
import type { UnitScope } from "./systemctl.ts";
import { assignments, mergeSections, renderBuild, type TypedBuildProps } from "./typed.ts";

/** The props of a `.build` file: what `Quadlet.Build` takes, and what a container's companion build is made from. */
export interface BuildLikeProps extends BuildSource, TypedBuildProps {
  tag?: string;
  buildArgs?: Record<string, string>;
  target?: string;
  pull?: PullPolicy;
  arch?: string;
  variant?: string;
  labels?: Record<string, string>;
  auth?: RegistryAuth;
  build?: QuadletSection;
  unit?: QuadletSection;
  service?: QuadletSection;
  scope?: UnitScope;
}

/**
 * Read a build context and describe the directory it is staged in on the host:
 * `<stage root>/<stageKind>-<name>/{context,Dockerfile,auth.json}`.
 */
export const prepareBuild = (
  props: BuildLikeProps,
  stageKind: string,
  name: string,
  transport: Transport,
) =>
  readBuildSource(props).pipe(
    Effect.flatMap((source) => stageBuild(props, stageKind, name, transport, source)),
  );

/** Describe the staged directory for a build source that is already read: a context, or a bundled program. */
export const stageBuild = (
  props: BuildLikeProps,
  stageKind: string,
  name: string,
  transport: Transport,
  source: ReadBuildSource,
) =>
  Effect.gen(function* () {
    const dir = yield* stageDirOf(transport, props.scope ?? "system", stageKind, name);
    const files: StageFile[] = [
      { path: "context", mode: 0o755, bytes: undefined },
      ...source.files.map((file) => ({ ...file, path: `context/${file.path}` })),
      { path: "Dockerfile", mode: 0o644, bytes: source.dockerfile },
      ...(props.auth ? [yield* authFileOf(props.auth)] : []),
    ];
    return yield* makeStaged(dir, files);
  });

/** The `.build` file a build's props describe. `staged` is `undefined` when only names are needed. */
export const buildSpecOf = (
  props: BuildLikeProps,
  name: string,
  staged: { readonly dir: string; readonly hash: string } | undefined,
): FileSpec => {
  const body: Record<string, QuadletValue> = {
    ...(staged
      ? { File: `${staged.dir}/Dockerfile`, SetWorkingDirectory: `${staged.dir}/context` }
      : {}),
    ...(props.auth && staged ? { AuthFile: `${staged.dir}/auth.json` } : {}),
    ...(props.buildArgs && Object.keys(props.buildArgs).length > 0
      ? { BuildArg: assignments(props.buildArgs) }
      : {}),
    ...(props.target ? { Target: props.target } : {}),
    ...(props.pull ? { Pull: props.pull } : {}),
    ...(props.arch ? { Arch: props.arch } : {}),
    ...(props.variant ? { Variant: props.variant } : {}),
    ...(props.labels && Object.keys(props.labels).length > 0
      ? { Label: assignments(props.labels) }
      : {}),
    ...renderBuild(props),
  };
  return {
    kind: "build",
    name,
    inputs: staged?.hash,
    first: ["ImageTag", props.tag ?? `localhost/${name}:latest`],
    body: mergeSections(body, props.build),
    unit: props.unit,
    service: props.service,
    install: false,
    scope: props.scope ?? "system",
  };
};
