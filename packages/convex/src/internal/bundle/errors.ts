import * as Data from "effect/Data";

/** No installed `convex` package is reachable from the app folder. */
export class ConvexPackageNotFound extends Data.TaggedError("ConvexPackageNotFound")<{
  readonly message: string;
  readonly appDir: string;
}> {}

/** The app's `convex` version is older than the oldest one this builder was checked against, or is not 1.x. */
export class UnsupportedConvexVersion extends Data.TaggedError("UnsupportedConvexVersion")<{
  readonly message: string;
  readonly version: string;
  /** The supported versions, as a semver range. */
  readonly supported: string;
}> {}

/** The esbuild that the app's `convex` package depends on is missing or cannot load. */
export class EsbuildNotFound extends Data.TaggedError("EsbuildNotFound")<{
  readonly message: string;
  readonly convexDir: string;
}> {}

/** A file or folder of the app breaks a rule of the Convex bundler. */
export class InvalidConvexProject extends Data.TaggedError("InvalidConvexProject")<{
  readonly message: string;
  readonly path: string;
}> {}

/** A bundle imports a `_generated` file that does not exist. */
export class GeneratedCodeMissing extends Data.TaggedError("GeneratedCodeMissing")<{
  readonly message: string;
  readonly errors: ReadonlyArray<string>;
}> {}

/** esbuild rejected the app's code. */
export class BundleFailed extends Data.TaggedError("BundleFailed")<{
  readonly message: string;
  readonly errors: ReadonlyArray<string>;
}> {}
