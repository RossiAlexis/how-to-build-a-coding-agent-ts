import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bash } from "./bash_tool.js";
import { codeSearch, listFiles as listFilesFind } from "./code_search_tool.js";
import { editFile } from "./edit_tool.js";
import { listFiles as listFilesWalk, readFile as quietReadFile } from "./list_files.js";
import { readFile as readFileStage } from "./read.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const tsx = fileURLToPath(new URL("./node_modules/tsx/dist/cli.mjs", import.meta.url));

const stages = [
  "chat.ts",
  "read.ts",
  "list_files.ts",
  "bash_tool.ts",
  "edit_tool.ts",
  "code_search_tool.ts",
];

const credentialKeys = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "AI_GATEWAY_API_KEY",
  "XAI_API_KEY",
  "AI_MODEL",
];

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of credentialKeys) delete env[key];
  return { ...env, ...extra };
}

function runStage(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsx, script, ...args], {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${script} ${args.join(" ")} timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 20_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.stdin.end();
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function captureStdout(fn: () => void): string {
  const chunks: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stdout.write;
  try {
    fn();
  } finally {
    process.stdout.write = original;
  }
  return chunks.join("");
}

async function checkStages(): Promise<void> {
  const missing = await Promise.all(stages.map((stage) => runStage(stage, [], cleanEnv())));
  for (const [index, result] of missing.entries()) {
    const stage = stages[index] ?? "";
    assert.equal(
      result.code,
      1,
      `${stage} should exit 1 without a credential, got ${result.code}\n${result.stdout}\n${result.stderr}`,
    );
    assert.match(result.stderr, /no Claude credential is set/);
    assert.doesNotMatch(result.stdout, /Chat with /);
  }

  const subscriptionOnly = await runStage(
    "chat.ts",
    [],
    cleanEnv({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-not-sent" }),
  );
  assert.equal(subscriptionOnly.code, 1, subscriptionOnly.stderr);
  assert.match(subscriptionOnly.stderr, /CLAUDE_CODE_OAUTH_TOKEN is set/);
  assert.match(subscriptionOnly.stderr, /does not send it/);

  const grokSubscription = await runStage(
    "chat.ts",
    ["--model", "xai:grok-4.7"],
    cleanEnv(),
  );
  assert.equal(grokSubscription.code, 1, grokSubscription.stderr);
  assert.match(grokSubscription.stderr, /XAI_API_KEY is not set/);
  assert.match(grokSubscription.stderr, /Grok subscription/);

  const started = await Promise.all(
    stages.map((stage) =>
      runStage(stage, [], cleanEnv({ ANTHROPIC_AUTH_TOKEN: "test-token-not-real" })),
    ),
  );
  for (const [index, result] of started.entries()) {
    const stage = stages[index] ?? "";
    assert.equal(
      result.code,
      0,
      `${stage} should start and exit on EOF, got ${result.code}\n${result.stdout}\n${result.stderr}`,
    );
    assert.match(result.stdout, /Chat with anthropic:claude-opus-4-6 \(use 'ctrl-c' to quit\)/);
  }

  const grok = await runStage(
    "chat.ts",
    ["--model", "xai:grok-4.7"],
    cleanEnv({ XAI_API_KEY: "xai-test-not-real" }),
  );
  assert.equal(grok.code, 0, `${grok.stdout}\n${grok.stderr}`);
  assert.match(grok.stdout, /Chat with xai:grok-4\.7 \(use 'ctrl-c' to quit\)/);

  const verbose = await runStage(
    "chat.ts",
    ["--verbose"],
    cleanEnv({ ANTHROPIC_AUTH_TOKEN: "test-token-not-real" }),
  );
  assert.equal(verbose.code, 0, verbose.stderr);
  assert.match(verbose.stderr, /Verbose logging enabled/);
  assert.match(verbose.stderr, /Language model ready: anthropic:claude-opus-4-6/);
  assert.match(verbose.stderr, /Starting chat session/);
  assert.match(verbose.stderr, /User input ended, breaking from chat loop/);
  assert.match(verbose.stderr, /Chat session ended/);
}

function checkTools(): void {
  const logged = captureStdout(() => {
    const [content, error] = readFileStage(JSON.stringify({ path: "riddle.txt" }));
    assert.equal(error, null);
    assert.match(content, /neigh/);
  });
  assert.match(logged, /Reading file: riddle.txt/);
  assert.match(logged, /Successfully read file riddle.txt \(175 bytes\)/);

  const [missing, missingError] = readFileStage(JSON.stringify({ path: "no-such-file-smoke.txt" }));
  assert.equal(missing, "");
  assert.ok(missingError);

  assert.throws(() => readFileStage("not-json"), SyntaxError);

  const quiet = captureStdout(() => {
    const [content, error] = quietReadFile(JSON.stringify({ path: "riddle.txt" }));
    assert.equal(error, null);
    assert.match(content, /neigh/);
  });
  assert.equal(quiet, "");

  const dir = mkdtempSync(path.join(tmpdir(), "agent-list-"));
  try {
    writeFileSync(path.join(dir, "b.txt"), "b");
    writeFileSync(path.join(dir, "a.txt"), "a");
    mkdirSync(path.join(dir, "sub"));
    writeFileSync(path.join(dir, "sub", "c.txt"), "c");
    mkdirSync(path.join(dir, ".devenv"));
    writeFileSync(path.join(dir, ".devenv", "secret.txt"), "nope");
    mkdirSync(path.join(dir, ".git"));
    writeFileSync(path.join(dir, ".git", "config"), "git");

    const [listed, listError] = listFilesWalk(JSON.stringify({ path: dir }));
    assert.equal(listError, null);
    assert.equal(
      listed,
      JSON.stringify([".git/", ".git/config", "a.txt", "b.txt", "sub/", "sub/c.txt"]),
    );

    const [found, findError] = listFilesFind(JSON.stringify({ path: dir }));
    assert.equal(findError, null);
    const foundFiles = JSON.parse(found) as string[];
    assert.ok(foundFiles.some((file) => file.endsWith("a.txt")));
    assert.ok(foundFiles.some((file) => file.endsWith("sub/c.txt") || file.endsWith("sub\\c.txt")));
    assert.ok(!foundFiles.some((file) => file.includes(".devenv")));
    assert.ok(!foundFiles.some((file) => file.includes(".git")));
    assert.ok(!foundFiles.some((file) => file.endsWith("/")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const empty = mkdtempSync(path.join(tmpdir(), "agent-empty-"));
  try {
    const [walkOut, walkErr] = listFilesWalk(JSON.stringify({ path: empty }));
    assert.equal(walkErr, null);
    assert.equal(walkOut, "null");
    const [findOut, findErr] = listFilesFind(JSON.stringify({ path: empty }));
    assert.equal(findErr, null);
    assert.equal(findOut, "[]");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }

  const [hello, helloError] = bash(JSON.stringify({ command: "echo hello" }));
  assert.equal(helloError, null);
  assert.equal(hello, "hello");

  const [failed, failedError] = bash(JSON.stringify({ command: "echo oops >&2; exit 3" }));
  assert.equal(failedError, null);
  assert.match(failed, /Command failed with error: exit status 3/);
  assert.match(failed, /oops/);

  const [badText, badError] = bash("not-json");
  assert.equal(badText, "");
  assert.ok(badError instanceof SyntaxError);

  const scratch = mkdtempSync(path.join(tmpdir(), "agent-edit-"));
  try {
    const created = path.join(scratch, "nested", "hello.txt");
    const [createdOut, createdErr] = editFile(
      JSON.stringify({ path: created, old_str: "", new_str: "hello\n" }),
    );
    assert.equal(createdErr, null);
    assert.match(createdOut, /Successfully created file/);
    assert.equal(readFileSync(created, "utf8"), "hello\n");

    const [edited, editErr] = editFile(
      JSON.stringify({ path: created, old_str: "hello", new_str: "$&-ok" }),
    );
    assert.equal(editErr, null);
    assert.equal(edited, "OK");
    assert.equal(readFileSync(created, "utf8"), "$&-ok\n");

    writeFileSync(created, "x x\n");
    const [dup, dupErr] = editFile(
      JSON.stringify({ path: created, old_str: "x", new_str: "y" }),
    );
    assert.equal(dup, "");
    assert.match(dupErr?.message ?? "", /found 2 times/);

    const [same, sameErr] = editFile(
      JSON.stringify({ path: created, old_str: "x", new_str: "x" }),
    );
    assert.equal(same, "");
    assert.match(sameErr?.message ?? "", /invalid input parameters/);

    const [appended, appendErr] = editFile(
      JSON.stringify({ path: created, old_str: "", new_str: "!" }),
    );
    assert.equal(appendErr, null);
    assert.equal(appended, "OK");
    assert.equal(readFileSync(created, "utf8"), "x x\n!");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const searchDir = mkdtempSync(path.join(tmpdir(), "agent-search-"));
  try {
    writeFileSync(path.join(searchDir, "main.js"), "const hello = 1;\nconst Hello = 2;\n");
    writeFileSync(path.join(searchDir, "notes.txt"), "hello notes\n");
    const many = Array.from({ length: 51 }, () => "TODO item").join("\n") + "\n";
    writeFileSync(path.join(searchDir, "todos.txt"), many);

    const [both, bothErr] = codeSearch(
      JSON.stringify({ pattern: "hello", path: searchDir }),
    );
    assert.equal(bothErr, null);
    assert.match(both, /main\.js/);
    assert.match(both, /notes\.txt/);

    const [sensitive, sensitiveErr] = codeSearch(
      JSON.stringify({ pattern: "Hello", path: searchDir, case_sensitive: true }),
    );
    assert.equal(sensitiveErr, null);
    assert.match(sensitive, /Hello/);
    assert.doesNotMatch(sensitive, /const hello/);

    const [typed, typedErr] = codeSearch(
      JSON.stringify({ pattern: "hello", path: searchDir, file_type: "js" }),
    );
    assert.equal(typedErr, null);
    assert.match(typed, /main\.js/);
    assert.doesNotMatch(typed, /notes\.txt/);

    const [none, noneErr] = codeSearch(
      JSON.stringify({ pattern: "no-such-pattern-xyz", path: searchDir }),
    );
    assert.equal(noneErr, null);
    assert.equal(none, "No matches found");

    const [emptyPattern, emptyErr] = codeSearch(JSON.stringify({ pattern: "" }));
    assert.equal(emptyPattern, "");
    assert.match(emptyErr?.message ?? "", /pattern is required/);

    const [limited, limitedErr] = codeSearch(
      JSON.stringify({ pattern: "TODO", path: path.join(searchDir, "todos.txt") }),
    );
    assert.equal(limitedErr, null);
    assert.match(limited, /showing first 50 of 51 matches/);
  } finally {
    rmSync(searchDir, { recursive: true, force: true });
  }
}

await checkStages();
checkTools();
process.stdout.write("smoke: all stages and tools passed\n");
