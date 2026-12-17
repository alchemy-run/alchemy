import { Split, Forward, Remote, type App } from "@alchemy.run/nanocode/Cloudflare/SessionRunner";

type Env = App.Env & { TOKEN: string };
type Runner = ReturnType<typeof Split.create<Env>>;
const runner: Runner = Split.create<Env>({
  hands: "attached",
  authenticate: (request, env) =>
    env.TOKEN && Remote.bearerToken(request) === env.TOKEN ? "test" : null,
  egress: () =>
    Forward.create({
      async fetch() {
        const events = [
          {
            type: "message_start",
            message: {
              type: "message",
              id: "msg_split",
              model: "claude-haiku-5-5",
              role: "assistant",
              content: [],
              usage: { input_tokens: 1, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "split-ok" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ];
        return new Response(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    }),
  workspace: false,
  subagents: false,
});

export const SessionRunner: Runner["SessionRunner"] = runner.SessionRunner;
export default { fetch: runner.fetch.bind(runner) };
