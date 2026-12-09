import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createXai } from "@ai-sdk/xai";
import type { JSONSchema7 } from "@ai-sdk/provider";
import {
  gateway,
  jsonSchema,
  tool,
  type AssistantModelMessage,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";

// The Go workshop hard-codes anthropic.ModelClaudeOpus4_6. This is the same
// default, written as provider:model so another provider is a flag change.
export const DEFAULT_MODEL = "anthropic:claude-opus-4-6";

export type InputSchema = {
  type: "object";
  properties?: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
};

export type ModelTurn = {
  assistant: AssistantModelMessage;
  parts: Array<
    | { type: "text"; text: string }
    | { type: "tool-call"; id: string; name: string; input: unknown }
  >;
};

type ModelRef = {
  id: string;
  provider: string;
  modelId: string;
};

export type ResolvedModel = ModelRef & {
  model: LanguageModel;
};

export function modelIdFromArgs(argv: string[]): string {
  const index = argv.indexOf("--model");
  if (index === -1) return process.env.AI_MODEL || DEFAULT_MODEL;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    process.stderr.write("Error: --model needs a value like anthropic:claude-opus-4-6\n");
    process.exit(1);
  }
  return value;
}

export function parseModelRef(ref: string): ModelRef {
  const separator = ref.indexOf(":");
  if (separator <= 0 || separator === ref.length - 1) {
    process.stderr.write(
      `Error: model ${JSON.stringify(ref)} must look like provider:model-id\n` +
        "Examples: anthropic:claude-opus-4-6, xai:grok-4.7, openai:gpt-5.4,\n" +
        "          google:gemini-2.5-pro, gateway:spacexai/grok-4.7\n",
    );
    process.exit(1);
  }
  return {
    id: ref,
    provider: ref.slice(0, separator),
    modelId: ref.slice(separator + 1),
  };
}

// A Claude Pro/Max/Team subscription is not an API credential for this client.
// `claude setup-token` mints CLAUDE_CODE_OAUTH_TOKEN for Claude Code and the
// Agent SDK. Sending it to the Messages API means pretending to be the Claude
// Code CLI, which this workshop does not do.
export function missingCredentialMessage(provider: string): string | null {
  switch (provider) {
    case "anthropic": {
      if (process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY) return null;
      const subscription = process.env.CLAUDE_CODE_OAUTH_TOKEN
        ? "CLAUDE_CODE_OAUTH_TOKEN is set. That is a Claude Code subscription token, and this program does not send it.\n\n"
        : "";
      return (
        "Error: no Claude credential is set.\n" +
        subscription +
        "A claude.ai subscription (Pro, Max, Team) is billed through Claude Code, not through this chat.\n" +
        "To call Claude here without pasting an API key, sign in with the Anthropic CLI and export its bearer token:\n" +
        "\n" +
        "  ant auth login\n" +
        '  set -a; eval "$(ant auth print-credentials --env)"; set +a\n' +
        "\n" +
        "That sets ANTHROPIC_AUTH_TOKEN. It is an OAuth token for a Console workspace, so usage is API usage, not the chat subscription.\n" +
        "\n" +
        "A Console API key also works:\n" +
        "\n" +
        '  export ANTHROPIC_API_KEY="your-api-key-here"\n' +
        "\n" +
        "Other providers skip Anthropic entirely:\n" +
        "\n" +
        "  npm run chat -- --model xai:grok-4.7            # XAI_API_KEY\n" +
        "  npm run chat -- --model openai:gpt-5.4          # OPENAI_API_KEY\n" +
        "  npm run chat -- --model google:gemini-2.5-pro   # GOOGLE_GENERATIVE_AI_API_KEY\n" +
        "  npm run chat -- --model gateway:spacexai/grok-4.7  # AI_GATEWAY_API_KEY\n"
      );
    }
    case "xai":
      if (process.env.XAI_API_KEY) return null;
      return (
        "Error: XAI_API_KEY is not set.\n" +
        "A Grok subscription (SuperGrok, X Premium, grok.com) is the chat plan. It is not an API key, and this program does not send it.\n" +
        "The xAI developer API bills credits from https://console.x.ai separately from that subscription.\n" +
        "\n" +
        '  export XAI_API_KEY="xai-..."\n' +
        "  npm run chat -- --model xai:grok-4.7\n" +
        "\n" +
        "One Vercel AI Gateway key can call Grok too:\n" +
        "\n" +
        "  npm run chat -- --model gateway:spacexai/grok-4.7\n"
      );
    case "openai":
      if (process.env.OPENAI_API_KEY) return null;
      return (
        "Error: OPENAI_API_KEY is not set.\n" +
        "Export it, or pick another --model.\n"
      );
    case "google":
      if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) return null;
      return (
        "Error: GOOGLE_GENERATIVE_AI_API_KEY is not set.\n" +
        "Export it, or pick another --model.\n"
      );
    case "gateway":
      if (process.env.AI_GATEWAY_API_KEY) return null;
      return (
        "Error: AI_GATEWAY_API_KEY is not set.\n" +
        "The gateway model id looks like gateway:spacexai/grok-4.7.\n" +
        "One Vercel AI Gateway key can call many providers.\n"
      );
    default:
      return (
        `Error: unknown provider ${JSON.stringify(provider)}.\n` +
        "Use anthropic, xai, openai, google, or gateway.\n"
      );
  }
}

export function resolveModel(argv: string[]): ResolvedModel {
  const parsed = parseModelRef(modelIdFromArgs(argv));
  const missing = missingCredentialMessage(parsed.provider);
  if (missing) {
    process.stderr.write(missing);
    process.exit(1);
  }
  return { ...parsed, model: createLanguageModel(parsed.provider, parsed.modelId) };
}

function createLanguageModel(provider: string, modelId: string): LanguageModel {
  switch (provider) {
    case "anthropic": {
      const authToken = process.env.ANTHROPIC_AUTH_TOKEN;
      if (authToken) {
        // Bearer token, not x-api-key. The OAuth beta matches the official
        // SDK when the token came from `ant auth`, not from Claude Code.
        return createAnthropic({
          authToken,
          headers: { "anthropic-beta": "oauth-2025-04-20" },
        })(modelId);
      }
      return createAnthropic()(modelId);
    }
    case "xai":
      return createXai()(modelId);
    case "openai":
      return createOpenAI()(modelId);
    case "google":
      return createGoogle()(modelId);
    case "gateway":
      return gateway(modelId);
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}

const stringOutput = jsonSchema<string>({ type: "string" });

// Tools are described to the model here. They are not executed here: each
// stage still runs the tool and sends the result back, which is the loop the
// workshop is teaching. stopWhen defaults to one step, so generateText returns
// after a single model call.
export function toAiTools(
  tools: Array<{ name: string; description: string; inputSchema: InputSchema }>,
): ToolSet {
  return Object.fromEntries(
    tools.map((item) => [
      item.name,
      tool({
        description: item.description,
        inputSchema: jsonSchema(item.inputSchema as JSONSchema7),
        outputSchema: stringOutput,
      }),
    ]),
  );
}

export function toModelTurn(result: {
  response: { messages: readonly ModelMessage[] };
  content: ReadonlyArray<{
    type: string;
    text?: string;
    toolCallId?: string;
    toolName?: string;
    input?: unknown;
  }>;
}): ModelTurn {
  const assistant = result.response.messages.find((message) => message.role === "assistant");
  if (!assistant || assistant.role !== "assistant") {
    throw new Error("The model returned no assistant message");
  }

  const parts: ModelTurn["parts"] = [];
  for (const part of result.content) {
    if (part.type === "text" && typeof part.text === "string") {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "tool-call" && part.toolCallId && part.toolName) {
      parts.push({
        type: "tool-call",
        id: part.toolCallId,
        name: part.toolName,
        input: part.input,
      });
    }
  }
  return { assistant, parts };
}
