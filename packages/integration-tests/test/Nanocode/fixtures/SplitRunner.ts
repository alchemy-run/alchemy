import { Split, Forward, Remote, type App } from "@alchemy.run/nanocode/Cloudflare/SessionRunner";
import model from "./ModelWorker.ts";

type Env = App.Env & { TOKEN: string };
type Runner = ReturnType<typeof Split.create<Env>>;
const runner: Runner = Split.create<Env>({
  hands: "attached",
  authenticate: (request, env) =>
    env.TOKEN && Remote.bearerToken(request) === env.TOKEN ? "test" : null,
  egress: () => Forward.create(model),
  workspace: false,
  subagents: false,
});

export const SessionRunner: Runner["SessionRunner"] = runner.SessionRunner;
export default { fetch: runner.fetch.bind(runner) };
