import type { AnyModel } from "@alchemy.run/ai/Model";

export interface ProcessSettings {
  readonly name: string;
  readonly actorKeys: readonly string[];
}

export interface DeclaredProcess extends ProcessSettings {
  readonly binding: string;
  readonly models: readonly AnyModel[];
}
