import { Revision, revision } from "./Revision.ts";

export default revision(
  import.meta.url,
  Revision.toLayer({ description: "Revision" })`Answer with revision-one.`,
);
