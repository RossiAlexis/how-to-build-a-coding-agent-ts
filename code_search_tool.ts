import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

// Same model id as anthropic.ModelClaudeOpus4_6 in the Go SDK.
const MODEL = "claude-opus-4-6";

// log.SetOutput / log.SetFlags. Verbose matches LstdFlags|Lshortfile on stderr.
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

function requireApiKey(): void {
  // The Go client reports a missing key only when the first request is sent.
  // Fail here so a missing key exits immediately with a clear message.
  if (!process.env.ANTHROPIC_API_KEY) {
    process.stderr.write(
      "Error: ANTHROPIC_API_KEY is not set.\n" +
        "Export your key and try again:\n" +
        '  export ANTHROPIC_API_KEY="your-api-key-here"\n',
    );
    process.exit(1);
  }
}

// bufio.Scanner.Scan reports EOF by returning false. The readline async
// iterator does the same: done means stdin closed.
async function readLine(lines: AsyncIterator<string>): Promise<[string, boolean]> {
  const next = await lines.next();
  if (next.done) return ["", false];
  return [next.value, true];
}

// Go: func(input json.RawMessage) (string, error)
type ToolFunction = (input: string) => [string, Error | null];

type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Anthropic.Tool.InputSchema;
  function: ToolFunction;
};

class Agent {
  constructor(
    private client: Anthropic,
    private getUserMessage: () => Promise<[string, boolean]>,
    private tools: ToolDefinition[],
    private verbose: boolean,
  ) {}

  async run(): Promise<void> {
    const conversation: Anthropic.MessageParam[] = [];

    if (this.verbose) log("Starting chat session with tools enabled");
    stdout.write("Chat with Claude (use 'ctrl-c' to quit)\n");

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
        log(`Sending message to Claude, conversation length: ${conversation.length}`);
      }

      let message: Anthropic.Message;
      try {
        message = await this.runInference(conversation);
      } catch (err) {
        if (this.verbose) log(`Error during inference: ${toError(err).message}`);
        throw err;
      }

      // Go calls message.ToParam(). Response blocks are sent back on the next request.
      conversation.push({
        role: message.role,
        content: message.content as unknown as Anthropic.MessageParam["content"],
      });

      // Keep processing until Claude stops using tools
      for (;;) {
        // Collect all tool uses and their results
        const toolResults: Anthropic.ToolResultBlockParam[] = [];
        let hasToolUse = false;

        if (this.verbose) {
          log(`Processing ${message.content.length} content blocks from Claude`);
        }

        for (const content of message.content) {
          switch (content.type) {
            case "text":
              stdout.write(`\u001b[93mClaude\u001b[0m: ${content.text}\n`);
              break;
            case "tool_use": {
              hasToolUse = true;
              // The TS SDK parses tool input into an object; Go exposes the raw JSON bytes.
              const rawInput = JSON.stringify(content.input) ?? "null";
              if (this.verbose) {
                log(`Tool use detected: ${content.name} with input: ${rawInput}`);
              }
              stdout.write(`\u001b[96mtool\u001b[0m: ${content.name}(${rawInput})\n`);

              // Find and execute the tool
              let toolResult = "";
              let toolError: Error | null = null;
              let toolFound = false;
              for (const tool of this.tools) {
                if (tool.name === content.name) {
                  if (this.verbose) log(`Executing tool: ${tool.name}`);
                  [toolResult, toolError] = tool.function(rawInput);
                  stdout.write(`\u001b[92mresult\u001b[0m: ${toolResult}\n`);
                  if (toolError) {
                    stdout.write(`\u001b[91merror\u001b[0m: ${toolError.message}\n`);
                  }
                  if (this.verbose) {
                    if (toolError) {
                      log(`Tool execution failed: ${toolError.message}`);
                    } else {
                      log(`Tool execution successful, result length: ${Buffer.byteLength(toolResult)} chars`);
                    }
                  }
                  toolFound = true;
                  break;
                }
              }

              if (!toolFound) {
                toolError = new Error(`tool '${content.name}' not found`);
                stdout.write(`\u001b[91merror\u001b[0m: ${toolError.message}\n`);
              }

              // Add tool result to collection
              toolResults.push({
                type: "tool_result",
                tool_use_id: content.id,
                content: toolError ? toolError.message : toolResult,
                is_error: toolError !== null,
              });
              break;
            }
          }
        }

        // If there were no tool uses, we're done
        if (!hasToolUse) break;

        // Send all tool results back and get Claude's response
        if (this.verbose) log(`Sending ${toolResults.length} tool results back to Claude`);
        conversation.push({ role: "user", content: toolResults });

        // Get Claude's response after tool execution
        try {
          message = await this.runInference(conversation);
        } catch (err) {
          if (this.verbose) log(`Error during followup inference: ${toError(err).message}`);
          throw err;
        }

        conversation.push({
          role: message.role,
          content: message.content as unknown as Anthropic.MessageParam["content"],
        });

        if (this.verbose) {
          log(`Received followup response with ${message.content.length} content blocks`);
        }

        // Continue loop to process the new message
      }
    }

    if (this.verbose) log("Chat session ended");
  }

  private async runInference(
    conversation: Anthropic.MessageParam[],
  ): Promise<Anthropic.Message> {
    const anthropicTools: Anthropic.Tool[] = this.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));

    if (this.verbose) {
      log(`Making API call to Claude with model: ${MODEL} and ${anthropicTools.length} tools`);
    }

    try {
      const message = await this.client.messages.create({
        model: MODEL,
        max_tokens: 1024,
        messages: conversation,
        tools: anthropicTools,
      });
      if (this.verbose) log("API call successful, response received");
      return message;
    } catch (err) {
      if (this.verbose) log(`API call failed: ${toError(err).message}`);
      throw err;
    }
  }
}

// Tool functions are exported for `npm run smoke`. Go exports them by capitalization.

type ReadFileInput = {
  path?: string;
};

type ListFilesInput = {
  path?: string;
};

type BashInput = {
  command?: string;
};

type CodeSearchInput = {
  pattern?: string;
  path?: string;
  file_type?: string;
  case_sensitive?: boolean;
};

const readFileInputSchema: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "The relative path of a file in the working directory.",
    },
  },
  required: ["path"],
  additionalProperties: false,
};

const listFilesInputSchema: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description:
        "Optional relative path to list files from. Defaults to current directory if not provided.",
    },
  },
  additionalProperties: false,
};

const bashInputSchema: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    command: {
      type: "string",
      description: "The bash command to execute.",
    },
  },
  required: ["command"],
  additionalProperties: false,
};

const codeSearchInputSchema: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    pattern: {
      type: "string",
      description: "The search pattern or regex to look for",
    },
    path: {
      type: "string",
      description: "Optional path to search in (file or directory)",
    },
    file_type: {
      type: "string",
      description: "Optional file extension to limit search to (e.g., 'go', 'js', 'py')",
    },
    case_sensitive: {
      type: "boolean",
      description: "Whether the search should be case sensitive (default: false)",
    },
  },
  required: ["pattern"],
  additionalProperties: false,
};

const readFileDefinition: ToolDefinition = {
  name: "read_file",
  description:
    "Read the contents of a given relative file path. Use this when you want to see what's inside a file. Do not use this with directory names.",
  inputSchema: readFileInputSchema,
  function: readFile,
};

const listFilesDefinition: ToolDefinition = {
  name: "list_files",
  description:
    "List files and directories at a given path. If no path is provided, lists files in the current directory.",
  inputSchema: listFilesInputSchema,
  function: listFiles,
};

const bashDefinition: ToolDefinition = {
  name: "bash",
  description: "Execute a bash command and return its output. Use this to run shell commands.",
  inputSchema: bashInputSchema,
  function: bash,
};

const codeSearchDefinition: ToolDefinition = {
  name: "code_search",
  description: `Search for code patterns using ripgrep (rg).

Use this to find code patterns, function definitions, variable usage, or any text in the codebase.
You can search by pattern, file type, or directory.`,
  inputSchema: codeSearchInputSchema,
  function: codeSearch,
};

// read.go panics if the tool input is not JSON. JSON.parse throws, which crashes
// this process the same way unless the caller catches it.
function mustParse<T>(input: string): T {
  return JSON.parse(input) as T;
}

// Bash and code_search return an unmarshal error instead of panicking.
function tryParse<T>(input: string): [T | null, Error | null] {
  try {
    return [JSON.parse(input) as T, null];
  } catch (err) {
    return [null, toError(err)];
  }
}

export function readFile(input: string): [string, Error | null] {
  const readFileInput = mustParse<ReadFileInput>(input);
  const filePath = readFileInput.path ?? "";

  log(`Reading file: ${filePath}`);
  try {
    const content = readFileSync(filePath, "utf8");
    log(`Successfully read file ${filePath} (${Buffer.byteLength(content)} bytes)`);
    return [content, null];
  } catch (err) {
    const error = toError(err);
    log(`Failed to read file ${filePath}: ${error.message}`);
    return ["", error];
  }
}

export function listFiles(input: string): [string, Error | null] {
  const listFilesInput = mustParse<ListFilesInput>(input);
  const dir = listFilesInput.path ? listFilesInput.path : ".";

  log(`Listing files in directory: ${dir}`);
  const result = spawnSync(
    "find",
    [dir, "-type", "f", "-not", "-path", "*/.devenv/*", "-not", "-path", "*/.git/*"],
    { encoding: "utf8" },
  );
  if (result.error || result.status !== 0) {
    const failure = result.error?.message ?? `exit status ${result.status}`;
    log(`Failed to list files in ${dir}: ${failure}`);
    return ["", new Error(failure)];
  }

  const trimmed = (result.stdout ?? "").trim();
  let files = trimmed.split("\n");
  if (files.length === 1 && files[0] === "") {
    files = [];
  }

  log(`Successfully listed ${files.length} files in ${dir}`);
  return [JSON.stringify(files), null];
}

// Go's CombinedOutput interleaves stdout and stderr as the process writes them.
// Node captures the streams separately; they are concatenated so the tool still
// returns one string.
function runBash(command: string): { output: string; failure: string | null } {
  const result = spawnSync("bash", ["-c", command], { encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error) return { output, failure: result.error.message };
  if (result.signal) return { output, failure: `signal: ${result.signal}` };
  if (result.status !== 0) return { output, failure: `exit status ${result.status}` };
  return { output, failure: null };
}

export function bash(input: string): [string, Error | null] {
  const [parsed, parseError] = tryParse<BashInput>(input);
  if (parseError || !parsed) return ["", parseError ?? new Error("invalid input")];

  const command = parsed.command ?? "";
  log(`Executing bash command: ${command}`);
  const { output, failure } = runBash(command);
  if (failure) {
    log(`Bash command failed: ${failure}`);
    return [`Command failed with error: ${failure}\nOutput: ${output}`, null];
  }

  log(`Bash command executed successfully, output length: ${Buffer.byteLength(output)} chars`);
  return [output.trim(), null];
}

export function codeSearch(input: string): [string, Error | null] {
  const [parsed, parseError] = tryParse<CodeSearchInput>(input);
  if (parseError || !parsed) return ["", parseError ?? new Error("invalid input")];

  const pattern = parsed.pattern ?? "";
  if (pattern === "") {
    log("CodeSearch failed: pattern is required");
    return ["", new Error("pattern is required")];
  }

  log(`Searching for pattern: ${pattern}`);

  // Build ripgrep command
  const args = ["rg", "--line-number", "--with-filename", "--color=never"];

  // Add case sensitivity flag. A missing bool is false in Go, so the search is
  // case-insensitive unless the model sets case_sensitive.
  if (!parsed.case_sensitive) {
    args.push("--ignore-case");
  }

  // Add file type filter if specified
  if (parsed.file_type) {
    args.push("--type", parsed.file_type);
  }

  // Add pattern
  args.push(pattern);

  // Add path if specified
  if (parsed.path) {
    args.push(parsed.path);
  } else {
    args.push(".");
  }

  // code_search_tool.go logs these args inside `if a := false`, which shadows
  // the verbose flag, so the original never prints them. The flag is in scope here.
  if (verboseLogging) {
    log(`Executing ripgrep with args: ${JSON.stringify(args)}`);
  }

  const command = args[0] ?? "rg";
  const result = spawnSync(command, args.slice(1), { encoding: "utf8" });

  // ripgrep returns exit code 1 when no matches are found, which is not an error
  if (result.status === 1) {
    log(`No matches found for pattern: ${pattern}`);
    return ["No matches found", null];
  }

  if (result.error || result.status !== 0) {
    const failure =
      result.error?.message ??
      (result.signal ? `signal: ${result.signal}` : `exit status ${result.status}`);
    log(`Ripgrep command failed: ${failure}`);
    return ["", new Error(`search failed: ${failure}`)];
  }

  const trimmed = (result.stdout ?? "").trim();
  const lines = trimmed.split("\n");

  log(`Found ${lines.length} matches for pattern: ${pattern}`);

  // Limit output to prevent overwhelming responses
  if (lines.length > 50) {
    return [
      `${lines.slice(0, 50).join("\n")}\n... (showing first 50 of ${lines.length} matches)`,
      null,
    ];
  }

  return [trimmed, null];
}

async function main(): Promise<void> {
  const verbose = process.argv.includes("--verbose");
  configureLogging(verbose);
  if (verbose) log("Verbose logging enabled");

  requireApiKey();

  const client = new Anthropic();
  if (verbose) log("Anthropic client initialized");

  const rl = createInterface({ input: stdin, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();

  const tools = [readFileDefinition, listFilesDefinition, bashDefinition, codeSearchDefinition];
  if (verbose) log(`Initialized ${tools.length} tools`);
  const agent = new Agent(client, () => readLine(lines), tools, verbose);
  try {
    await agent.run();
  } catch (err) {
    if (err instanceof SyntaxError) throw err;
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
