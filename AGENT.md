# Agent Instructions

TypeScript port of [Geoffrey Huntley](https://github.com/ghuntley)'s workshop [how-to-build-a-coding-agent](https://github.com/ghuntley/how-to-build-a-coding-agent). The original `AGENT.md` describes a Nix/devenv + Go environment. This file describes the same workshop, adapted to Node.

## Development Environment

- Node.js 20 or newer
- npm
- [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) on `PATH` for `code_search_tool.ts`

The original project uses [devenv](https://devenv.sh/). This port does not. `npm install` is the setup step.

## Commands

- `npm install` — install dependencies
- `npm run typecheck` — `tsc --noEmit` (strict)
- `npm run smoke` — start every stage without calling the API, and exercise the tool functions

### Application Commands

- `npm run chat` — simple chat (`chat.ts`). Default model `anthropic:claude-opus-4-6`. Grok is `npm run chat -- --model xai:grok-4.7` with `XAI_API_KEY`
- `npm run read` — chat with file reading (`read.ts`)
- `npm run list_files` — chat with file listing and reading (`list_files.ts`)
- `npm run bash_tool` — chat with file operations and bash (`bash_tool.ts`)
- `npm run edit_tool` — chat with read, list, bash, and edit (`edit_tool.ts`)
- `npm run code_search_tool` — chat with read, list, bash, and ripgrep (`code_search_tool.ts`)

Pass `--verbose` after the script name by adding it to the npm command:

```bash
npm run chat -- --verbose
npm run edit_tool -- --verbose
```

### Verbose Logging

All stages support `--verbose` for detailed execution logging.

**What verbose logging shows:**

- API calls (model id, success/failure)
- Tool execution details (which tools are called, input parameters, results)
- File operations (reading, writing, listing files with sizes/counts)
- Bash command execution (commands run, output, errors)
- Conversation flow (message processing, content blocks)
- Error details

**Log output locations:**

- **Verbose mode**: detailed logs go to stderr with timestamps and file locations
- **Normal mode**: tool traces from `log()` go to stdout with no prefix; the chat transcript goes to stdout

**Common troubleshooting scenarios:**

- **API failures**: check verbose logs for authentication errors or rate limits
- **Tool failures**: see exactly which tool failed and why (file not found, permission errors)
- **Unexpected responses**: view the conversation flow and Claude's text
- **Performance**: see when each API call starts and finishes

## Architecture

- **Runtime**: Node.js, TypeScript, run with `tsx` (no separate build step)
- **Structure**: six self-contained terminal programs. Each file copies the previous stage and adds one capability, matching the Go workshop
- **Model**: selected in `model.ts`. Default `anthropic:claude-opus-4-6`. Grok is provider `xai` and needs `XAI_API_KEY` from console.x.ai, not a grok.com subscription login

## Troubleshooting

### Environment Issues

- A missing credential exits before the prompt and names the variable. `XAI_API_KEY` is the Grok credential. `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` is the Claude credential
- A Claude or Grok chat subscription is not that credential
- Run `npm install` if `tsx` or the AI SDK cannot be resolved
- Run `npm run typecheck` after edits

## Notes

- Set the credential for the provider in `--model` or `AI_MODEL` before talking to a model
- Each stage is a terminal chat. Use ctrl-c to quit
- `prompts/` holds the exercise prompts from the original repo. Paste them into the chat; the programs do not load those files themselves
