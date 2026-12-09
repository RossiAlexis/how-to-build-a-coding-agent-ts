import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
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

type EditFileInput = {
  path?: string;
  old_str?: string;
  new_str?: string;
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

const editFileInputSchema: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "The path to the file",
    },
    old_str: {
      type: "string",
      description:
        "Text to search for - must match exactly and must only have one match exactly",
    },
    new_str: {
      type: "string",
      description: "Text to replace old_str with",
    },
  },
  required: ["path", "old_str", "new_str"],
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

const editFileDefinition: ToolDefinition = {
  name: "edit_file",
  description: `Make edits to a text file.

Replaces 'old_str' with 'new_str' in the given file. 'old_str' and 'new_str' MUST be different from each other.

If the file specified with path doesn't exist, it will be created.
`,
  inputSchema: editFileInputSchema,
  function: editFile,
};

// read.go panics if the tool input is not JSON. JSON.parse throws, which crashes
// this process the same way unless the caller catches it.
function mustParse<T>(input: string): T {
  return JSON.parse(input) as T;
}

// Bash and edit_file return an unmarshal error instead of panicking.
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

// filepath.Walk is depth-first and lexical. filepath.Rel reports "." for the
// root; Node's path.relative reports "".
function walk(root: string, visit: (relPath: string, isDir: boolean) => "skip" | undefined): void {
  const step = (abs: string): void => {
    const info = lstatSync(abs);
    const relPath = path.relative(root, abs).split(path.sep).join("/") || ".";
    const isDir = info.isDirectory();
    if (visit(relPath, isDir) === "skip") return;
    if (!isDir) return;
    const names = readdirSync(abs).sort();
    for (const name of names) {
      step(path.join(abs, name));
    }
  };
  step(root);
}

export function listFiles(input: string): [string, Error | null] {
  const listFilesInput = mustParse<ListFilesInput>(input);
  const dir = listFilesInput.path ? listFilesInput.path : ".";

  log(`Listing files in directory: ${dir}`);
  const files: string[] = [];
  try {
    walk(dir, (relPath, isDir) => {
      // Skip .devenv directory and its contents
      if (isDir && (relPath === ".devenv" || relPath.startsWith(".devenv/"))) {
        return "skip";
      }
      if (relPath !== ".") {
        files.push(isDir ? `${relPath}/` : relPath);
      }
      return undefined;
    });
  } catch (err) {
    const error = toError(err);
    log(`Failed to list files in ${dir}: ${error.message}`);
    return ["", error];
  }

  // encoding/json marshals a nil slice as null. An empty directory never appends,
  // so the Go slice stays nil and the tool returns null rather than [].
  const payload = files.length === 0 ? "null" : JSON.stringify(files);
  log(`Successfully listed ${files.length} files in ${dir}`);
  return [payload, null];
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

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  while (from <= haystack.length) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) return count;
    count += 1;
    from = index + needle.length;
  }
  return count;
}

function createNewFile(filePath: string, content: string): [string, Error | null] {
  log(`Creating new file: ${filePath} (${Buffer.byteLength(content)} bytes)`);
  const dir = path.dirname(filePath);
  if (dir !== ".") {
    log(`Creating directory: ${dir}`);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o755 });
    } catch (err) {
      const error = toError(err);
      log(`Failed to create directory ${dir}: ${error.message}`);
      return ["", new Error(`failed to create directory: ${error.message}`)];
    }
  }

  try {
    writeFileSync(filePath, content, { mode: 0o644 });
  } catch (err) {
    const error = toError(err);
    log(`Failed to create file ${filePath}: ${error.message}`);
    return ["", new Error(`failed to create file: ${error.message}`)];
  }

  log(`Successfully created file ${filePath}`);
  return [`Successfully created file ${filePath}`, null];
}

export function editFile(input: string): [string, Error | null] {
  const [parsed, parseError] = tryParse<EditFileInput>(input);
  if (parseError || !parsed) return ["", parseError ?? new Error("invalid input")];

  const filePath = parsed.path ?? "";
  const oldStr = parsed.old_str ?? "";
  const newStr = parsed.new_str ?? "";

  if (filePath === "" || oldStr === newStr) {
    log("EditFile failed: invalid input parameters");
    return ["", new Error("invalid input parameters")];
  }

  log(
    `Editing file: ${filePath} (replacing ${Buffer.byteLength(oldStr)} chars with ${Buffer.byteLength(newStr)} chars)`,
  );

  let oldContent: string;
  try {
    oldContent = readFileSync(filePath, "utf8");
  } catch (err) {
    const error = toError(err);
    if (isNotFound(err) && oldStr === "") {
      log(`File does not exist, creating new file: ${filePath}`);
      return createNewFile(filePath, newStr);
    }
    log(`Failed to read file ${filePath}: ${error.message}`);
    return ["", error];
  }

  let newContent: string;
  // Special case: if old_str is empty, we're appending to the file
  if (oldStr === "") {
    newContent = oldContent + newStr;
  } else {
    // Count occurrences first to ensure we have exactly one match
    const count = countOccurrences(oldContent, oldStr);
    if (count === 0) {
      log(`EditFile failed: old_str not found in file ${filePath}`);
      return ["", new Error("old_str not found in file")];
    }
    if (count > 1) {
      log(
        `EditFile failed: old_str found ${count} times in file ${filePath}, must be unique`,
      );
      return ["", new Error(`old_str found ${count} times in file, must be unique`)];
    }
    // String.prototype.replace treats $ in the replacement as patterns.
    // Go's strings.Replace does not, so splice the text directly.
    const index = oldContent.indexOf(oldStr);
    newContent = oldContent.slice(0, index) + newStr + oldContent.slice(index + oldStr.length);
  }

  try {
    writeFileSync(filePath, newContent, { mode: 0o644 });
  } catch (err) {
    const error = toError(err);
    log(`Failed to write file ${filePath}: ${error.message}`);
    return ["", error];
  }

  log(`Successfully edited file ${filePath}`);
  return ["OK", null];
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

  const tools = [readFileDefinition, listFilesDefinition, bashDefinition, editFileDefinition];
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
