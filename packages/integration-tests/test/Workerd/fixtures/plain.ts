/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from "cloudflare:workers";
// A WebAssembly module, bundled as it is: `add(a, b)`.
import addModule from "./add.wasm";
import type { PlainEnv } from "./plain-bindings.ts";

/** A class the module exports itself, with no Alchemy code in it. */
export class Tally extends DurableObject {
  async add(): Promise<number> {
    const n = ((await this.ctx.storage.get<number>("n")) ?? 0) + 1;
    await this.ctx.storage.put("n", n);
    return n;
  }

  /** A facet: a child object with storage of its own, inside this one. */
  async note(): Promise<number> {
    const exports = (this.ctx as unknown as { exports: { Note: DurableObjectClass } }).exports;
    const facet = this.ctx.facets.get("note", () => ({ class: exports.Note })) as unknown as {
      bump(): Promise<number>;
    };
    return facet.bump();
  }
}

/** The class a `Tally` runs as a facet. No namespace binds it. */
export class Note extends DurableObject {
  async bump(): Promise<number> {
    const n = ((await this.ctx.storage.get<number>("n")) ?? 0) + 1;
    await this.ctx.storage.put("n", n);
    return n;
  }
}

const add = new WebAssembly.Instance(addModule).exports.add as (a: number, b: number) => number;

/** A Worker written without Effect: its handlers read `env` directly. */
export default {
  async fetch(request: Request, env: PlainEnv): Promise<Response> {
    const tally = env.TALLY.get(env.TALLY.idFromName("plain"));
    switch (new URL(request.url).pathname) {
      case "/wasm":
        return Response.json({ sum: add(20, 22) });
      case "/facet":
        return Response.json({ note: await tally.note() });
      default:
        await env.NOTES.put("plain", env.GREETING);
        return Response.json({ note: await env.NOTES.get("plain"), tally: await tally.add() });
    }
  },
};
