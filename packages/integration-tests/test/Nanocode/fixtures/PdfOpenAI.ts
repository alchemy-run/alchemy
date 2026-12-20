import * as AIOpenAI from "@alchemy.run/ai/OpenAI";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { OpenAiPdf, PdfReaderLive, token } from "./PdfReader.ts";

const azure = Config.option(
  Config.all({
    account: Config.String("AZURE_OPENAI_ACCOUNT"),
    deployment: Config.String("AZURE_OPENAI_DEPLOYMENT"),
  }),
);

/**
 * A native workspace Agent whose turns run on OpenAI through the Effect model
 * route: on an Azure OpenAI deployment's v1 API when `AZURE_OPENAI_ACCOUNT`
 * is set, else on OpenAI's own.
 */
export default AgentSessions(
  "PdfOpenAI",
  PdfReaderLive,
  {
    main: import.meta.url,
    provider: "effect",
    model: OpenAiPdf,
    token,
    workspace: true,
    workersDev: true,
  },
  Layer.unwrap(
    Effect.map(azure, (route) =>
      AIOpenAI.Model(
        OpenAiPdf,
        Option.match(route, {
          onNone: () => ({ model: "gpt-5.4-mini", images: true, pdfs: true }),
          onSome: ({ account, deployment }) => ({
            model: deployment,
            apiUrl: `https://${account}.openai.azure.com/openai/v1`,
            apiKey: Config.Redacted("AZURE_OPENAI_API_KEY"),
            images: true,
            pdfs: true,
          }),
        }),
      ),
    ),
  ).pipe(Layer.orDie),
);
