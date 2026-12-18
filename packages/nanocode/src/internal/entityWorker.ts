import type { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import type { Storage } from "../Runtime.ts";

export async function entityStorage(db: InstanceDatabase["Service"]): Promise<Storage["Service"]> {
  if (db.kind !== "durable-object") throw new Error("The Worker runner requires a Durable Object");
  const { Sql } = await import("nanocode-ts/cloudflare");
  return {
    module: () => async () => (await import("nanocode-ts/nanocode_wasm.wasm")).default,
    sql: Sql.create(db.storage as Parameters<typeof Sql.create>[0]),
  };
}
