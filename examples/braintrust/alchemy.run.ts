import * as Braintrust from "@alchemy.run/braintrust";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BraintrustExample",
  {
    providers: Braintrust.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const project = yield* Braintrust.Project("SupportProject", {
      name: `alchemy-support-agent-${yield* Alchemy.Stage}`,
      description: "Production support agent traces, datasets, and prompts",
    });

    const dataset = yield* Braintrust.Dataset("GoldenDataset", {
      project_id: project.id,
      name: "golden-qa",
      description: "Golden evaluation cases",
    });

    const prompt = yield* Braintrust.Prompt("ClassifierPrompt", {
      project_id: project.id,
      name: "Ticket Classifier",
      slug: "ticket-classifier",
      prompt_data: {
        prompt: {
          type: "chat",
          messages: [
            { role: "system", content: "Classify the user's support ticket." },
            { role: "user", content: "{{input}}" },
          ],
        },
        options: { model: "gpt-4o-mini" },
      },
    });

    const score = yield* Braintrust.ProjectScore("HelpfulnessScore", {
      project_id: project.id,
      name: "Helpfulness",
      score_type: "slider",
      description: "Human review helpfulness score",
    });

    return {
      projectId: project.id,
      datasetId: dataset.id,
      promptId: prompt.id,
      scoreId: score.id,
    };
  }),
);
