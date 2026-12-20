import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AnthropicPdf, PdfReaderLive, token } from "./PdfReader.ts";

const bedrock = Config.option(
  Config.all({
    region: Config.String("BEDROCK_REGION").pipe(Config.withDefault("us-east-1")),
    model: Config.String("BEDROCK_MODEL").pipe(
      Config.withDefault("us.anthropic.claude-sonnet-5-5"),
    ),
    apiKey: Config.Redacted("AWS_BEARER_TOKEN_BEDROCK"),
  }),
);

/**
 * A native workspace Agent whose turns run on Anthropic through the Effect
 * model route: on Bedrock's Anthropic Messages API when
 * `AWS_BEARER_TOKEN_BEDROCK` is set, else on Anthropic's own.
 */
export default AgentSessions(
  "PdfAnthropic",
  PdfReaderLive,
  {
    main: import.meta.url,
    provider: "effect",
    model: AnthropicPdf,
    token,
    workspace: true,
    workersDev: true,
  },
  Layer.unwrap(
    Effect.map(bedrock, (route) =>
      AIAnthropic.Model(
        AnthropicPdf,
        Option.match(route, {
          onNone: () => ({ model: "claude-sonnet-5-5", images: true, pdfs: true }),
          onSome: ({ region, model, apiKey }) => ({
            model,
            apiUrl: `https://bedrock-runtime.${region}.amazonaws.com/anthropic`,
            apiKey,
            images: true,
            pdfs: true,
          }),
        }),
      ),
    ),
  ).pipe(Layer.orDie),
);
