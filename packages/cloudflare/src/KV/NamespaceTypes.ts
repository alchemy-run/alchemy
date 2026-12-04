import * as Data from "effect/Data";

export { NamespaceError } from "alchemy/Workers/Workerd/KV";

export class NamespaceModeMismatch extends Data.TaggedError("NamespaceModeMismatch")<{
  namespaceId: string;
  expected: "instant" | "classic";
}> {
  get message() {
    return `Namespace ${this.namespaceId} does not have the expected ${this.expected} mode`;
  }
}
