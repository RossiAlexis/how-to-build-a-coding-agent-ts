# 🧠 Build Your Own Coding Agent via a Step-by-Step Workshop

> TypeScript port of [Geoffrey Huntley](https://github.com/ghuntley)’s workshop
> [how-to-build-a-coding-agent](https://github.com/ghuntley/how-to-build-a-coding-agent)
> ([ghuntley.com/agent](https://ghuntley.com/agent/)).
> The original is Go. This repo keeps the same stages, tool names, and teaching order
> so you can read the two side by side. Diff a file with the next one
> (`diff -u read.ts list_files.ts`) to see only what that step adds.
>
> The original repository does not publish a license file. This port is a learning
> derivative of that workshop: the explanations follow the original, rewritten around
> TypeScript. See [License](#license).

Welcome! 👋 This workshop will guide you through building your own **AI-powered coding assistant** — starting from a basic chatbot, and adding powerful tools like file reading, shell command execution, and code searching.

You don’t need to be an AI expert. Just follow along and build step-by-step!

🌐 **Want a detailed overview?** Check out the blog post: [ghuntley.com/agent](https://ghuntley.com/agent/)

| Stage | Original (Go) | This repo | Run |
| ----- | ------------- | --------- | --- |
| 1 | `chat.go` | `chat.ts` | `npm run chat` |
| 2 | `read.go` | `read.ts` | `npm run read` |
| 3 | `list_files.go` | `list_files.ts` | `npm run list_files` |
| 4 | `bash_tool.go` | `bash_tool.ts` | `npm run bash_tool` |
| 5 | `edit_tool.go` | `edit_tool.ts` | `npm run edit_tool` |
| 6 | `code_search_tool.go` | `code_search_tool.ts` | `npm run code_search_tool` |

---

## 🎯 What You'll Learn

By the end of this workshop, you’ll understand how to:

- ✅ Connect to the Anthropic Claude API
- ✅ Build a simple AI chatbot
- ✅ Add tools like reading files, editing code, and running commands
- ✅ Handle tool requests and errors
- ✅ Build an agent that gets smarter with each step

---

## 🛠️ What We're Building

You’ll build 6 versions of a coding assistant.

Each version adds more features:

1. **Basic Chat** — talk to Claude
2. **File Reader** — read code files
3. **File Explorer** — list files in folders
4. **Command Runner** — run shell commands
5. **File Editor** — modify files
6. **Code Search** — search your codebase with patterns

```mermaid
graph LR
    subgraph "Application Progression"
        A[chat.ts<br/>Basic Chat] --> B[read.ts<br/>+ File Reading]
        B --> C[list_files.ts<br/>+ Directory Listing]
        C --> D[bash_tool.ts<br/>+ Shell Commands]
        D --> E[edit_tool.ts<br/>+ File Editing]
        E --> F[code_search_tool.ts<br/>+ Code Search]
    end

    subgraph "Tool Capabilities"
        G[No Tools] --> H[read_file]
        H --> I[read_file<br/>list_files]
        I --> J[read_file<br/>list_files<br/>bash]
        J --> K[read_file<br/>list_files<br/>bash<br/>edit_file]
        K --> L[read_file<br/>list_files<br/>bash<br/>code_search]
    end

    A -.-> G
    B -.-> H
    C -.-> I
    D -.-> J
    E -.-> K
    F -.-> L
```

At the end, you’ll end up with a powerful local developer assistant!

Stage 6 swaps `edit_file` for `code_search`, the same swap the Go program makes.

---

## 🧱 How It Works (Architecture)

Each agent works like this:

1. Waits for your input
2. Sends it to Claude
3. Claude may respond directly or ask to use a tool
4. The agent runs the tool (e.g., read a file)
5. Sends the result back to Claude
6. Claude gives you the final answer

We call this the **event loop** — it's like the agent's heartbeat.

```mermaid
graph TB
    subgraph "Agent Architecture"
        A[Agent] --> B[Anthropic Client]
        A --> C[Tool Registry]
        A --> D[getUserMessage Function]
        A --> E[Verbose Logging]
    end

    subgraph "Shared Event Loop"
        F[Start Chat Session] --> G[Get User Input]
        G --> H{Empty Input?}
        H -->|Yes| G
        H -->|No| I[Add to Conversation]
        I --> J[runInference]
        J --> K[Claude Response]
        K --> L{Tool Use?}
        L -->|No| M[Display Text]
        L -->|Yes| N[Execute Tools]
        N --> O[Collect Results]
        O --> P[Send Results to Claude]
        P --> J
        M --> G
    end

    subgraph "Tool Execution Loop"
        N --> Q[Find Tool by Name]
        Q --> R[Execute Tool Function]
        R --> S[Capture Result/Error]
        S --> T[Add to Tool Results]
        T --> U{More Tools?}
        U -->|Yes| Q
        U -->|No| O
    end
```

## 🚀 Getting Started

### ✅ Prerequisites

* Node.js 20 or newer
* [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) for stage 6
* A credential for the model you want to talk to. The default is Claude. Grok, OpenAI, and Google are the same programs with a different `--model`.

The original workshop uses Go 1.24.2+ or [devenv](https://devenv.sh/). This port does not. Node and npm are enough.

### 🔧 Set Up Your Environment

```bash
npm install
npm run typecheck
```

`npm run smoke` starts every stage without calling a provider, and it runs the tool functions on their own.

### 🔐 Choose a model

`model.ts` is the only place that picks the provider. Every stage imports it. The default is `anthropic:claude-opus-4-6`, the same model id as the Go workshop.

```bash
npm run chat -- --model xai:grok-4.7
npm run read -- --model openai:gpt-5.4
npm run edit_tool -- --model google:gemini-2.5-pro
npm run chat -- --model gateway:spacexai/grok-4.7
```

`AI_MODEL` sets the same value for every stage when you do not pass `--model`.

| Provider | Example | Credential |
| -------- | ------- | ---------- |
| `anthropic` | `anthropic:claude-opus-4-6` | `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` |
| `xai` | `xai:grok-4.7` | `XAI_API_KEY` from [console.x.ai](https://console.x.ai) |
| `openai` | `openai:gpt-5.4` | `OPENAI_API_KEY` |
| `google` | `google:gemini-2.5-pro` | `GOOGLE_GENERATIVE_AI_API_KEY` |
| `gateway` | `gateway:spacexai/grok-4.7` | `AI_GATEWAY_API_KEY` |

A missing credential exits before the prompt and names the variable to set.

A claude.ai subscription (Pro, Max, Team) and a Grok subscription (SuperGrok, X Premium, grok.com) are chat plans. They are not API keys. `claude setup-token` writes `CLAUDE_CODE_OAUTH_TOKEN` for Claude Code. This workshop calls the Vercel AI SDK and does not send that token, and it does not pretend to be the Grok CLI to spend a SuperGrok login. Claude without a pasted API key uses `ant auth login`, which sets `ANTHROPIC_AUTH_TOKEN` for a Console workspace. Grok uses `XAI_API_KEY`, billed as API credits, not as the chat subscription.

```bash
export XAI_API_KEY="xai-..."
npm run chat -- --model xai:grok-4.7
```

---

## 🏁 Start with the Basics

### 1. `chat.ts` — Basic Chat

A simple chatbot that talks to Claude.

```bash
npm run chat
```

* ➡️ Try: “Hello!”
* ➡️ Add `--verbose` to see detailed logs: `npm run chat -- --verbose`

---

## 🛠️ Add Tools (One Step at a Time)

### 2. `read.ts` — Read Files

Now Claude can read files from your computer.

```bash
npm run read
```

* ➡️ Try: “Read fizzbuzz.js”
* ➡️ Or paste `prompts/01-read_file.md`

---

### 3. `list_files.ts` — Explore Folders

Lets Claude look around your directory.

```bash
npm run list_files
```

* ➡️ Try: “List all files in this folder”
* ➡️ Try: “What’s in fizzbuzz.js?”
* ➡️ Or paste `prompts/02-list_files.md`

---

### 4. `bash_tool.ts` — Run Shell Commands

Allows Claude to run terminal commands.

```bash
npm run bash_tool
```

* ➡️ Try: “Run git status”
* ➡️ Try: “List all .ts files using bash”
* ➡️ Or paste `prompts/03-bash_tool.md`

---

### 5. `edit_tool.ts` — Edit Files

Claude can now **modify code**, create files, and make changes.

```bash
npm run edit_tool
```

* ➡️ Try: “Create a Python hello world script”
* ➡️ Try: “Add a comment to the top of fizzbuzz.js”
* ➡️ Or paste `prompts/04-edit_tool.md`

---

### 6. `code_search_tool.ts` — Search Code

Use pattern search (powered by [ripgrep](https://github.com/BurntSushi/ripgrep)).

```bash
npm run code_search_tool
```

* ➡️ Try: “Find all function definitions in TypeScript files”
* ➡️ Try: “Search for TODO comments”

---

## 🧪 Sample Files (Already Included)

1. `fizzbuzz.js`: for file reading and editing
1. `riddle.txt`: a fun text file to explore
1. `AGENT.md`: info about the project environment
1. `prompts/`: the exercise prompts from the original repo. Paste them into the chat; the programs do not load them for you

The original gitignores `fizzbuzz.js` (the edit exercise creates it) and also lists it as a sample. This port commits a starter so “Read fizzbuzz.js” works before you reach stage 5.

---

## 🐞 Troubleshooting

**Credential not working?**

* The process exits before the prompt and names the variable it expected
* A Claude or Grok chat subscription is not that variable. See [Choose a model](#-choose-a-model)
* `echo $XAI_API_KEY` or `echo $ANTHROPIC_AUTH_TOKEN` shows whether the shell has the value

**TypeScript errors?**

* Run `npm install`
* Run `npm run typecheck`
* Use Node.js 20 or newer

**Tool errors?**

* Use `--verbose` for full error logs (`npm run edit_tool -- --verbose`)
* Check file paths and permissions
* Stage 6 needs `rg` on your `PATH`

---

## 💡 How Tools Work (Under the Hood)

Tools are like plugins. You define:

* **Name** (e.g., `read_file`)
* **Input Schema** (what info it needs)
* **Function** (what it does)

Example tool definition:

```typescript
const readFileDefinition: ToolDefinition = {
  name: "read_file",
  description: "Reads the contents of a file",
  inputSchema: readFileInputSchema,
  function: readFile,
};
```

The Go workshop builds that schema by reflecting a struct (`GenerateSchema[ReadFileInput]()`). These programs write the same fields and descriptions as JSON Schema objects, so you can read the contract without a reflection library. A tool function returns `[output, error]`, the TypeScript shape of Go’s `(string, error)`.

---

## 🧭 Workshop Path: Learn by Building

| Phase | What to Focus On |
| ----- | ---------------- |
| **1** | `chat.ts`: API integration and response handling |
| **2** | `read.ts`: Tool system, input schema |
| **3** | `list_files.ts`: Multiple tools, file system |
| **4** | `bash_tool.ts`: Shell execution, error capture |
| **5** | `edit_tool.ts`: File editing, safety checks |
| **6** | `code_search_tool.ts`: Pattern search, ripgrep |

---

## 🚀 What's Next?

Once you complete the workshop, try building:

* Custom tools (e.g., API caller, web scraper)
* Tool chains (run tools in a sequence)
* Memory features (remember things across sessions)
* A web UI for your agent
* Integration with other AI models

---

## 📦 Summary

This workshop helps you:

* Understand agent architecture
* Learn to build smart assistants
* Grow capabilities step-by-step
* Practice using Claude and TypeScript together

The Go original is the companion text. Read `chat.go` next to `chat.ts`, then move one file at a time.

---

## Differences from the Go workshop

Intentional, so the TypeScript still teaches the same loop:

* Each stage is still one self-contained program. `model.ts` is the shared exception: it selects the provider so switching from Claude to Grok does not get copied into all six files. `npm run <stage>` replaces `go run <file>.go`. The original Makefile builds five binaries and leaves out `code_search_tool.go`; the npm scripts include every stage.
* Calls go through the Vercel AI SDK (`ai`) instead of `@anthropic-ai/sdk`. The tool loop stays in each stage. `generateText` is one model call; the stage still runs tools and sends the results back.
* The default model is still `claude-opus-4-6`. `--model xai:grok-4.7` (and OpenAI, Google, or the AI Gateway) uses the same stages.
* A missing credential exits before the prompt. The Go client fails later, on the first request. Chat-subscription tokens are not accepted.
* Tool input schemas are handwritten JSON Schema (`type`, `properties`, `required`, `additionalProperties: false`) with the same descriptions as the Go struct tags. `GenerateSchema` only forwarded `Properties`.
* Stdin uses `node:readline`. Ctrl-c still quits.
* `edit_file` splices text directly. `String.prototype.replace` would treat `$` in the replacement as a pattern; `strings.Replace` does not.
* Bash stdout and stderr are concatenated. Go’s `CombinedOutput` interleaves them as they are written.
* `code_search` logs the ripgrep arguments when `--verbose` is set. The Go file wraps that log in `if a := false`, so it never runs.
* A failed inference sets exit code 1. The Go `main` prints the error and still exits 0.
* `fizzbuzz.js` is committed. The original gitignores it.
* devenv, the Makefile, `go.mod`, and `renovate.json` are Go/Nix setup and are not part of this port.

---

## License

The original repository ([ghuntley/how-to-build-a-coding-agent](https://github.com/ghuntley/how-to-build-a-coding-agent), © Geoffrey Huntley) does not include a LICENSE file. This port does not add one. Treat the workshop text and the structure of the examples as Geoffrey Huntley’s, and use the original repository’s terms if they are clarified later.

---

Have fun exploring and building your own AI-powered tools! 💻✨

If you have questions or ideas, feel free to fork the repo, open issues, or connect with the community!
