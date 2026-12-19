/**
 * Read the video track's display size from an MP4: the last 8 bytes of the
 * `tkhd` box hold width and height as 16.16 fixed-point numbers.
 */
export const videoDimensions = (mp4: Uint8Array) => {
  const view = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  for (let i = 4; i + 4 <= mp4.length; i++) {
    if (mp4[i] === 0x74 && mp4[i + 1] === 0x6b && mp4[i + 2] === 0x68 && mp4[i + 3] === 0x64) {
      const end = i - 4 + view.getUint32(i - 4);
      const width = view.getUint32(end - 8) >>> 16;
      const height = view.getUint32(end - 4) >>> 16;
      if (width > 0 && height > 0) return { width, height };
    }
  }
  return undefined;
};
