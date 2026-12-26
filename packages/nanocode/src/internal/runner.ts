import { type App, Split } from "nanocode-ts/cloudflare";

/**
 * The SDK's `Split.create`, with event reads and cancels answered by a second runner that runs
 * no turns.
 *
 * The SDK uses the session it holds open for both, and Cloudflare fails a turn whose storage
 * connection another request touched. Without a session of its own the runner reads the log
 * again, and leaves a cancel to the session object, which tells the turn itself. A session held
 * open also numbers its events higher than any later read does, so a cursor from it would skip
 * some.
 */
export function create<E extends App.Env>(options: create.Options<E>): create.ReturnType<E> {
  const runner = Split.create<E>(options);
  const idle = Split.create<E>(options);
  type Entry = InstanceType<typeof runner.SessionRunner>;
  return {
    ...runner,
    fetch(request, env, ctx) {
      const { pathname } = new URL(request.url);
      const other = /^\/sessions\/[^/]+\/(events|turns\/[^/]+\/cancel)$/.test(pathname);
      return (other ? idle : runner).fetch(request, env, ctx);
    },
    SessionRunner: class extends runner.SessionRunner {
      override cancel(...args: Parameters<Entry["cancel"]>) {
        return new idle.SessionRunner(this.ctx, this.env).cancel(...args);
      }
      override events(...args: Parameters<Entry["events"]>) {
        return new idle.SessionRunner(this.ctx, this.env).events(...args);
      }
    },
  };
}

export declare namespace create {
  type Limits = Split.create.Limits;
  type Options<E extends App.Env> = Split.create.Options<E>;
  type ReturnType<E extends App.Env> = Split.create.ReturnType<E>;
  type Session = Split.create.Session;
}
