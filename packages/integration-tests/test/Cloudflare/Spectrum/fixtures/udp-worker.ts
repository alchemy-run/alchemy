import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

const decoder = new TextDecoder();

/**
 * The origin of a UDP Worker-origin Spectrum application: answers each
 * datagram with `<protocol>:<payload upper-cased>` until the flow idles out.
 */
export default class SpectrumUdpWorker extends Cloudflare.Worker<SpectrumUdpWorker>()(
  "SpectrumUdpWorker",
  {
    main: import.meta.url,
    // UDP ingress is default-on from compatibility date 2026-12-16.
    compatibility: { flags: ["udp_ingress"] },
  },
  Effect.gen(function* () {
    return {
      connect: Effect.fn(
        function* (socket) {
          const { pull } = yield* socket.reader;
          const writer = yield* socket.writer;
          while (true) {
            for (const packet of yield* pull) {
              const text = typeof packet === "string" ? packet : decoder.decode(packet);
              yield* writer.write(`${socket.protocol}:${text.toUpperCase()}`);
            }
          }
          // A pull fails once Spectrum ends the idle flow.
        },
        Effect.catch(() => Effect.void),
      ),
    };
  }),
) {}
