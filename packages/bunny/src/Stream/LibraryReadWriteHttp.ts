import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type BoundLibrary, makeHttpLibraryBinding } from "./LibraryHttp.ts";
import { makeReadLibraryClient } from "./LibraryReadHttp.ts";
import { LibraryReadWrite, type ReadWriteLibraryClient } from "./LibraryReadWrite.ts";
import { makeWriteLibraryClient } from "./LibraryWriteHttp.ts";

/**
 * Runtime layer for {@link LibraryReadWrite} over the Stream HTTP API. The
 * host holds the library's API key.
 *
 * @layer
 * @provides Bunny.Stream.LibraryReadWrite
 * @product Stream
 */
export const ReadWriteLibraryHttp = Layer.effect(
  LibraryReadWrite,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "write",
      bind: (bind, library) => bind`Bunny.Stream.ReadWriteLibrary(${library})`,
      makeClient: makeReadWriteLibraryClient,
    }),
  ),
);

/** Build the combined client over a bound video library. */
export const makeReadWriteLibraryClient = (library: BoundLibrary): ReadWriteLibraryClient => ({
  ...makeReadLibraryClient(library),
  ...makeWriteLibraryClient(library),
});
