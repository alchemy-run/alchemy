import type { Environment } from "./entryPoints.ts";

export interface Module {
  readonly path: string;
  readonly source: string;
  readonly sourceMap?: string;
  readonly environment: Environment;
}
