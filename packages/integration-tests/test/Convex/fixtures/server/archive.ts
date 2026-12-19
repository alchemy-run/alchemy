import * as Convex from "@alchemy.run/convex/Server";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Headline } from "./headlines.ts";
import VaultLive, { Vault, Stamp } from "./Vault.ts";

export class Copy extends Convex.Query<Copy>()("entries:copy", {
  args: Headline,
  returns: Schema.String,
}) {}
export const Archive = Convex.Component("archive", { functions: [Copy], components: [Vault] });
export const CopyLive = Layer.succeed(Copy, (entry) => Vault.run(Stamp, entry));
export default Archive.make({ main: import.meta.url }, Layer.mergeAll(CopyLive, VaultLive));
