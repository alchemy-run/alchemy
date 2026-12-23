/**
 * The engine release every control plane runs by default.
 *
 * It must be the release of the `rivetkit` this package depends on, which
 * `package.json` pins to the same version: a node and its engine speak one
 * envoy protocol, and an engine older than its nodes answers every
 * `/envoys/connect` with 500. Pinned by digest, so the default can't change
 * under a deployed control plane when the tag is pushed again.
 *
 * @internal
 */
export const ENGINE_VERSION = "3.1.2";

/** @internal */
export const DEFAULT_ENGINE_IMAGE = `rivetdev/engine:${ENGINE_VERSION}@sha256:e5f7f49edd099f2d1846801cda356ee9c97cad65d68e5e347a314a042fbb632d`;
