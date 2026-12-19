import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type BoundLibrary, makeHttpLibraryBinding } from "./LibraryHttp.ts";
import { LibraryWrite, type WriteLibraryClient } from "./LibraryWrite.ts";

/**
 * Runtime layer for {@link LibraryWrite} over the Stream HTTP API. The host
 * holds the library's API key.
 *
 * @layer
 * @provides Bunny.Stream.LibraryWrite
 * @product Stream
 */
export const WriteLibraryHttp = Layer.effect(
  LibraryWrite,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "write",
      bind: (bind, library) => bind`Bunny.Stream.WriteLibrary(${library})`,
      makeClient: makeWriteLibraryClient,
    }),
  ),
);

/** Build the write client over a bound video library. */
export const makeWriteLibraryClient = (library: BoundLibrary): WriteLibraryClient => ({
  createVideo: (options) => library.call(stream.createVideo, options),
  uploadVideo: (videoId, body, options) =>
    library.call(stream.uploadVideo, { ...options, videoId, body }),
  fetchVideo: (options) => library.call(stream.fetchVideo, options),
  updateVideo: (videoId, options) => library.call(stream.updateVideo, { ...options, videoId }),
  deleteVideo: (videoId) => library.call(stream.deleteVideo, { videoId }),
  setVideoThumbnail: (videoId, source) =>
    library.call(stream.setVideoThumbnail, { ...source, videoId }),
  addVideoCaption: (videoId, srclang, caption) =>
    library.call(stream.addVideoCaption, { ...caption, videoId, srclang }),
  deleteVideoCaption: (videoId, srclang) =>
    library.call(stream.deleteVideoCaption, { videoId, srclang }),
  reencodeVideo: (videoId) => library.call(stream.reencodeVideo, { videoId }),
  repackageVideo: (videoId, options) =>
    library.call(stream.repackageVideo, { ...options, videoId }),
  transcribeVideo: (videoId, options) =>
    library.call(stream.transcribeVideo, { ...options, videoId }),
  triggerVideoSmartActions: (videoId, options) =>
    library.call(stream.triggerVideoSmartActions, { ...options, videoId }),
  addVideoOutputCodec: (videoId, outputCodecId) =>
    library.call(stream.addVideoOutputCodec, { videoId, outputCodecId }),
  cleanupVideoResolutions: (videoId, options) =>
    library.call(stream.cleanupVideoResolutions, { ...options, videoId }),
  getVideoStorageSize: (videoId) => library.call(stream.getVideoStorageSize, { videoId }),
  createCollection: (name) => library.call(stream.createCollection, { name }),
  updateCollection: (collectionId, name) =>
    library.call(stream.updateCollection, { collectionId, name }),
  deleteCollection: (collectionId) => library.call(stream.deleteCollection, { collectionId }),
});
