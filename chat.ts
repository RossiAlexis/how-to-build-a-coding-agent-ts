import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { generateText, type ModelMessage } from "ai";
import { resolveModel, toModelTurn, type ModelTurn } from "./model.js";

// log.SetOutput / log.SetFlags. Verbose matches LstdFlags|Lshortfile on stderr.
// Otherwise tool traces (there are none in this stage) would go to stdout with no prefix.
let verboseLogging = false;

function configureLogging(verbose: boolean): void {
  verboseLogging = verbose;
}

function goTimeStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function callerFileLine(): string {
  const frame = new Error().stack?.split("\n")[3] ?? "";
  const match = frame.match(/([^/\s]+):(\d+):\d+\)?$/);
  if (!match) return "unknown:0";
  return `${match[1]}:${match[2]}`;
}

function log(message: string): void {
  if (verboseLogging) {
    process.stderr.write(`${goTimeStamp(new Date())} ${callerFileLine()}: ${message}\n`);
  } else {
    process.stdout.write(`${message}\n`);
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

// bufio.Scanner.Scan reports EOF by returning false. The readline async
// iterator does the same: done means stdin closed.
async function readLine(lines: AsyncIterator<string>): Promise<[string, boolean]> {
  const next = await lines.next();
  if (next.done) return ["", false];
  return [next.value, true];
}

class Agent {
  constructor(
    private model: ReturnType<typeof resolveModel>["model"],
    private modelId: string,
    private getUserMessage: () => Promise<[string, boolean]>,
    private verbose: boolean,
  ) {}

  async run(): Promise<void> {
    const conversation: ModelMessage[] = [];

    if (this.verbose) log("Starting chat session");
    stdout.write(`Chat with ${this.modelId} (use 'ctrl-c' to quit)\n`);

    for (;;) {
      stdout.write("\u001b[94mYou\u001b[0m: ");
      const [userInput, ok] = await this.getUserMessage();
      if (!ok) {
        if (this.verbose) log("User input ended, breaking from chat loop");
        break;
      }

      // Skip empty messages
      if (userInput === "") {
        if (this.verbose) log("Skipping empty message");
        continue;
      }

      if (this.verbose) log(`User input received: ${JSON.stringify(userInput)}`);

      conversation.push({
        role: "user",
        content: [{ type: "text", text: userInput }],
      });

      if (this.verbose) {
        log(`Sending message to the model, conversation length: ${conversation.length}`);
      }

      let turn: ModelTurn;
      try {
        turn = await this.runInference(conversation);
      } catch (err) {
        if (this.verbose) log(`Error during inference: ${toError(err).message}`);
        throw err;
      }

      // The assistant turn is stored the way Go stores message.ToParam().
      conversation.push(turn.assistant);

      if (this.verbose) {
        log(`Received response from the model with ${turn.parts.length} content blocks`);
      }

      for (const content of turn.parts) {
        switch (content.type) {
          case "text":
            stdout.write(`\u001b[93mAssistant\u001b[0m: ${content.text}\n`);
            break;
        }
      }
    }

    if (this.verbose) log("Chat session ended");
  }

  private async runInference(conversation: ModelMessage[]): Promise<ModelTurn> {
    if (this.verbose) log(`Making API call with model: ${this.modelId}`);

    try {
      const message = await generateText({
        model: this.model,
        maxOutputTokens: 1024,
        messages: conversation,
      });
      if (this.verbose) log("API call successful, response received");
      return toModelTurn(message);
    } catch (err) {
      if (this.verbose) log(`API call failed: ${toError(err).message}`);
      throw err;
    }
  }
}

async function main(): Promise<void> {
  const verbose = process.argv.includes("--verbose");
  configureLogging(verbose);
  if (verbose) log("Verbose logging enabled");

  const resolved = resolveModel(process.argv);
  if (verbose) log(`Language model ready: ${resolved.id}`);

  const rl = createInterface({ input: stdin, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const agent = new Agent(resolved.model, resolved.id, () => readLine(lines), verbose);
  try {
    await agent.run();
  } catch (err) {
    stdout.write(`Error: ${toError(err).message}\n`);
    process.exitCode = 1;
  } finally {
    // readline holds stdin open, which would keep the process alive after main returns.
    rl.close();
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

// Go runs main because the file is package main. Importing a module would also
// run top-level code, so only start the chat when this file is the program.
if (isDirectRun()) {
  await main();
}
