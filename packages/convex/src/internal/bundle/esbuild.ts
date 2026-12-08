/**
 * The part of the esbuild API that the push request builder calls. The types
 * are written here because esbuild is not a dependency of this package: the
 * builder loads the copy that the app's own `convex` package depends on.
 */
import * as Effect from "effect/Effect";
import { BundleFailed, GeneratedCodeMissing } from "./errors.ts";

export interface Location {
  readonly file: string;
}

export interface Message {
  readonly text: string;
  readonly location: Location | null;
}

export interface OutputFile {
  readonly path: string;
  readonly text: string;
}

export interface Metafile {
  readonly inputs: Readonly<
    Record<
      string,
      {
        readonly bytes: number;
        readonly imports: ReadonlyArray<{ readonly path: string; readonly original?: string }>;
      }
    >
  >;
}

export interface BuildResult {
  readonly errors: ReadonlyArray<Message>;
  readonly warnings: ReadonlyArray<Message>;
  readonly outputFiles?: ReadonlyArray<OutputFile>;
  readonly metafile?: Metafile;
}

export interface OnResolveArgs {
  readonly path: string;
  readonly namespace: string;
  readonly resolveDir: string;
  readonly kind: string;
}

export interface OnResolveResult {
  readonly path?: string;
  readonly namespace?: string;
  readonly external?: boolean;
}

export interface OnLoadArgs {
  readonly path: string;
  readonly namespace: string;
}

export interface OnLoadResult {
  readonly contents?: string | Uint8Array;
  readonly loader?: "js" | "binary";
  readonly resolveDir?: string;
}

type MaybePromise<A> = A | Promise<A>;

export interface PluginBuild {
  readonly onResolve: (
    options: { readonly filter: RegExp; readonly namespace?: string },
    callback: (args: OnResolveArgs) => MaybePromise<OnResolveResult | null | undefined>,
  ) => void;
  readonly onLoad: (
    options: { readonly filter: RegExp; readonly namespace?: string },
    callback: (args: OnLoadArgs) => MaybePromise<OnLoadResult | null | undefined>,
  ) => void;
  readonly resolve: (
    path: string,
    options: { readonly kind: string; readonly resolveDir: string },
  ) => Promise<{ readonly path: string }>;
}

export interface Plugin {
  readonly name: string;
  readonly setup: (build: PluginBuild) => void;
}

export interface BuildOptions {
  readonly absWorkingDir: string;
  readonly entryPoints: ReadonlyArray<string>;
  readonly bundle: true;
  readonly platform: "browser" | "node";
  readonly format: "esm";
  readonly target: "esnext";
  readonly jsx?: "automatic";
  readonly outdir: string;
  readonly outbase: string;
  readonly conditions: ReadonlyArray<string>;
  readonly plugins: ReadonlyArray<Plugin>;
  readonly write: false;
  readonly sourcemap: boolean | "external";
  readonly sourcesContent?: boolean;
  readonly splitting: boolean;
  readonly chunkNames?: string;
  readonly treeShaking?: boolean;
  readonly minify?: boolean;
  readonly minifySyntax?: boolean;
  readonly minifyIdentifiers?: boolean;
  readonly minifyWhitespace?: boolean;
  readonly keepNames: boolean;
  readonly define?: Readonly<Record<string, string>>;
  readonly metafile: true;
  readonly logLevel: "silent";
}

export interface Esbuild {
  readonly version: string;
  readonly build: (options: BuildOptions) => Promise<BuildResult>;
}

/** What esbuild throws when a build fails. */
export interface BuildFailure {
  readonly errors: ReadonlyArray<Message>;
}

const hasProperty = <K extends string>(value: unknown, key: K): value is Record<K, unknown> =>
  typeof value === "object" && value !== null && key in value;

export const isEsbuild = (value: unknown): value is Esbuild =>
  hasProperty(value, "build") &&
  typeof value.build === "function" &&
  hasProperty(value, "version") &&
  typeof value.version === "string";

const isMessage = (value: unknown): value is Message =>
  hasProperty(value, "text") && typeof value.text === "string" && hasProperty(value, "location");

const isBuildFailure = (value: unknown): value is BuildFailure =>
  hasProperty(value, "errors") && Array.isArray(value.errors) && value.errors.every(isMessage);

const GENERATED_IMPORT = /Could not resolve "[^"]*_generated\//;

const failure = (errors: ReadonlyArray<string>) =>
  errors.some((error) => GENERATED_IMPORT.test(error))
    ? new GeneratedCodeMissing({
        errors,
        message: `The code imports a file in _generated that does not exist. Run \`convex codegen\` in the app folder, then try again.\n${errors.join("\n")}`,
      })
    : new BundleFailed({ errors, message: `esbuild failed:\n${errors.join("\n")}` });

const describe = (message: Message) =>
  message.location === null ? message.text : `${message.location.file}: ${message.text}`;

/** One esbuild build. Its result always has output files and a metafile. */
export const runBuild = Effect.fn(function* (esbuild: Esbuild, options: BuildOptions) {
  const result = yield* Effect.tryPromise({
    try: () => esbuild.build(options),
    catch: (cause) => failure(isBuildFailure(cause) ? cause.errors.map(describe) : [String(cause)]),
  });
  if (result.errors.length > 0) return yield* failure(result.errors.map(describe));
  return {
    outputFiles: result.outputFiles ?? [],
    inputs: result.metafile?.inputs ?? {},
  };
});

/**
 * The file that a key of esbuild's `metafile.inputs` names, or `undefined` for
 * a module that a plugin made. A `.wasm` file that a plugin read counts as a file.
 */
export const inputFile = (key: string): string | undefined => {
  if (key.startsWith("wasm-binary:")) return key.slice("wasm-binary:".length);
  return /^[\w()-]{2,}:/.test(key) ? undefined : key;
};
