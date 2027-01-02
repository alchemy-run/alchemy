// Writes and reads one document through the coordinator for the home in
// argv, prints what it read, and returns: the process must then exit by
// itself, with the coordinator still connected.
import * as Effect from "effect/Effect";
import { remoteVault } from "@/Auth/Coordinator.ts";

const vault = remoteVault(process.argv[2]!);
const read = await Effect.runPromise(
  Effect.andThen(
    vault.write("credentials/work/neon.json", "{}"),
    vault.read("credentials/work/neon.json"),
  ),
);
console.log(JSON.stringify(read));
