import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  UsageError,
  buildCodexExecArgs,
  companionPath,
  deriveTaskId,
  parseCliArgs,
} from "../scripts/lib/args.mjs";

describe("parseCliArgs & buildCodexExecArgs", () => {
  it("builds default fresh-run args with workspace-write and --no-read-memories", () => {
    const opts = parseCliArgs([
      "run",
      "--work-dir",
      "/repo",
      "--spec-file",
      "/repo/.codex-tasks/t1-spec.md",
      "--summary-file",
      "/repo/.codex-tasks/t1-summary.md",
    ]);
    assert.equal(opts.command, "run");
    assert.equal(opts.sandbox, "workspace-write");
    assert.equal(opts.noReadMemories, true);

    const args = buildCodexExecArgs(opts);
    assert.deepEqual(args, [
      "exec",
      "--cd",
      "/repo",
      "--sandbox",
      "workspace-write",
      "--color",
      "never",
      "--no-read-memories",
      "--json",
      "--output-last-message",
      "/repo/.codex-tasks/t1-summary.md",
      "-",
    ]);
  });

  it("allows all three official sandbox modes including danger-full-access", () => {
    for (const mode of ["read-only", "workspace-write", "danger-full-access"]) {
      const opts = parseCliArgs([
        "run",
        "--work-dir",
        "/repo",
        "--spec-file",
        "/repo/spec.md",
        "--summary-file",
        "/repo/summary.md",
        `--sandbox=${mode}`,
      ]);
      const args = buildCodexExecArgs(opts);
      const idx = args.indexOf("--sandbox");
      assert.equal(args[idx + 1], mode);
    }
  });

  it("rejects invalid sandbox and effort values with UsageError (exitCode 2)", () => {
    const badSandbox = parseCliArgs([
      "run",
      "--spec-file",
      "/a",
      "--summary-file",
      "/b",
      "--sandbox",
      "invalid-mode",
    ]);
    assert.throws(
      () => buildCodexExecArgs(badSandbox),
      (err) => err instanceof UsageError && err.exitCode === 2
    );

    const badEffort = parseCliArgs([
      "run",
      "--spec-file",
      "/a",
      "--summary-file",
      "/b",
      "--effort",
      "ultra",
    ]);
    assert.throws(
      () => buildCodexExecArgs(badEffort),
      (err) => err instanceof UsageError && err.exitCode === 2
    );
  });

  it("places --cd, --sandbox, --color, and --add-dir before `resume` and omits --no-read-memories", () => {
    const opts = parseCliArgs([
      "run",
      "--work-dir",
      "/repo",
      "--spec-file",
      "/repo/rework.md",
      "--summary-file",
      "/repo/rework-summary.md",
      "--sandbox",
      "workspace-write",
      "--add-dir",
      "/extra-a",
      "--add-dir",
      "/extra-b",
      "--effort",
      "high",
      "--model",
      "gpt-5.4",
      "--resume",
      "0195a1b2-c3d4-7000-8000-000000000001",
    ]);

    const args = buildCodexExecArgs(opts);
    assert.deepEqual(args, [
      "exec",
      "--cd",
      "/repo",
      "--sandbox",
      "workspace-write",
      "--color",
      "never",
      "--add-dir",
      "/extra-a",
      "--add-dir",
      "/extra-b",
      "resume",
      "--model",
      "gpt-5.4",
      "--effort",
      "high",
      "--json",
      "--output-last-message",
      "/repo/rework-summary.md",
      "0195a1b2-c3d4-7000-8000-000000000001",
      "-",
    ]);
    assert.equal(args.includes("--no-read-memories"), false);
  });

  it("supports --resume-last and rejects combining --resume with --resume-last", () => {
    const opts = parseCliArgs([
      "run",
      "--work-dir",
      "/repo",
      "--spec-file",
      "/repo/s.md",
      "--summary-file",
      "/repo/o.md",
      "--resume-last",
    ]);
    const args = buildCodexExecArgs(opts);
    const resumeIdx = args.indexOf("resume");
    assert.ok(resumeIdx > 0);
    assert.equal(args[resumeIdx + 1], "--last");
    assert.equal(args[args.length - 1], "-");

    const conflict = parseCliArgs([
      "run",
      "--spec-file",
      "/repo/s.md",
      "--summary-file",
      "/repo/o.md",
      "--resume",
      "0195aaaa-bbbb-7000-8000-000000000001",
      "--resume-last",
    ]);
    assert.throws(() => buildCodexExecArgs(conflict), UsageError);
  });

  it("enforces Codex CLI --worktree mutual-exclusion constraints", () => {
    const freshWorktree = parseCliArgs([
      "run",
      "--work-dir",
      "/repo",
      "--spec-file",
      "/repo/s.md",
      "--summary-file",
      "/repo/o.md",
      "--worktree",
    ]);
    const args = buildCodexExecArgs(freshWorktree);
    assert.equal(args.includes("--worktree"), true);

    for (const incompatible of [
      ["--resume", "0195aaaa-bbbb-7000-8000-000000000001"],
      ["--resume-last"],
      ["--ephemeral"],
      ["--ignore-user-config"],
    ]) {
      const bad = parseCliArgs([
        "run",
        "--spec-file",
        "/repo/s.md",
        "--summary-file",
        "/repo/o.md",
        "--worktree",
        ...incompatible,
      ]);
      assert.throws(() => buildCodexExecArgs(bad), UsageError);
    }
  });

  it("supports explicit --read-memories opt-in and rejects conflicting memory flags", () => {
    const optIn = parseCliArgs([
      "run",
      "--work-dir",
      "/repo",
      "--spec-file",
      "/repo/s.md",
      "--summary-file",
      "/repo/o.md",
      "--read-memories",
    ]);
    const args = buildCodexExecArgs(optIn);
    assert.equal(args.includes("--read-memories"), true);
    assert.equal(args.includes("--no-read-memories"), false);

    const conflict = parseCliArgs([
      "run",
      "--spec-file",
      "/repo/s.md",
      "--summary-file",
      "/repo/o.md",
      "--read-memories",
      "--no-read-memories",
    ]);
    assert.throws(() => buildCodexExecArgs(conflict), UsageError);
  });

  it("handles optional repeatable and pass-through flags cleanly", () => {
    const opts = parseCliArgs([
      "run",
      "--work-dir",
      "/repo",
      "--spec-file",
      "/repo/s.md",
      "--summary-file",
      "/repo/o.md",
      "--reasoning-effort",
      "xhigh",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-user-config",
      "--output-schema",
      "/repo/schema.json",
      "--image",
      "/repo/a.png",
      "--image",
      "/repo/b.png",
      "--no-json",
    ]);
    const args = buildCodexExecArgs(opts);
    assert.deepEqual(args, [
      "exec",
      "--cd",
      "/repo",
      "--sandbox",
      "workspace-write",
      "--color",
      "never",
      "--no-read-memories",
      "--effort",
      "xhigh",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-user-config",
      "--output-schema",
      "/repo/schema.json",
      "--image",
      "/repo/a.png",
      "--image",
      "/repo/b.png",
      "--output-last-message",
      "/repo/o.md",
      "-",
    ]);
  });

  it("derives companion paths and task IDs consistently", () => {
    assert.equal(companionPath("/x/feat-summary.md", ".patch"), "/x/feat.patch");
    assert.equal(companionPath("/x/feat-summary.md", "-meta.json"), "/x/feat-meta.json");
    assert.equal(companionPath("/x/out.md", ".log"), "/x/out.log");
    assert.equal(companionPath("/x/plain", ".log"), "/x/plain.log");

    assert.equal(deriveTaskId("/x/2026-auth-summary.md", ""), "2026-auth");
    assert.equal(deriveTaskId("", "/x/2026-auth-spec.md"), "2026-auth");
  });
});

const thread = "0195AAAA-bbbb-7000-8000-000000000001";
const invalid = (args) => assert.throws(
  () => parseCliArgs(args), (err) => err instanceof UsageError && err.exitCode === 2, args.join(" ")
);

it("rejects missing, empty, flag-swallowing and duplicate singleton values", () => {
  for (const flag of [
    "--sandbox", "--work-dir", "--spec-file", "--summary-file", "--log-file",
    "--diff-file", "--meta-file", "--task-id", "--resume", "--model", "--effort",
    "--reasoning-effort", "--output-schema", "--codex-bin", "--timeout-ms", "--image", "--add-dir",
  ]) {
    invalid([flag]);
    invalid([flag, "-h"]);
    invalid([flag, "--sandbox", "read-only"]);
    invalid([flag + "="]);
    if (flag !== "--image" && flag !== "--add-dir") {
      const value = flag === "--resume" ? thread : "1";
      invalid([flag, value, flag + "=" + value]);
    }
  }
  invalid(["--effort=low", "--reasoning-effort", "medium"]);
  for (const name of ["sandbox", "effort", "reasoning-effort", "resume", "task-id"]) {
    invalid(["--" + name + "=--last"]);
  }
  assert.deepEqual(parseCliArgs(["--image=-a", "--image=b"]).images, ["-a", "b"]);
  assert.equal(parseCliArgs(["--spec-file=-spec.md"]).specFile, "-spec.md");
});

it("checks commands and positional arity", () => {
  for (const args of [["launch"], ["run", "extra"], ["setup", "extra"], ["inspect", "a", "b"], ["--json", "extra"]]) {
    invalid(args);
  }
  assert.deepEqual(parseCliArgs(["inspect", thread]).positionals, [thread]);
  assert.equal(parseCliArgs(["help"]).command, "help");
});

it("requires an exact UUID and rejects either explicit memory flag on both resume modes", () => {
  for (const value of ["--last", " ", "my-thread", thread + "a", thread.slice(1), thread + " "]) {
    invalid(["--resume", value]);
  }
  assert.equal(parseCliArgs(["--resume=" + thread]).resume, thread);
  for (const flag of ["--read-memories", "--no-read-memories"]) {
    invalid(["--resume", thread, flag]);
    invalid([flag, "--resume-last"]);
  }
});

it("maintains valid agy-codex-pilot manifest, skill packaging, and clean paths", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "plugin.json"), "utf8"));
  assert.equal(manifest.name, "agy-codex-pilot");
  assert.equal(manifest.displayName, "AGY Codex Pilot");
  assert.equal(manifest.version, "1.1.0");
  assert.equal(manifest.logo, "assets/logo.svg");
  assert.equal(fs.existsSync(path.join(root, manifest.logo)), true);
  assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length === 3);

  const skillFile = path.join(root, "skills", "codex-pilot", "SKILL.md");
  assert.equal(fs.existsSync(skillFile), true);
  assert.equal(fs.existsSync(path.join(root, "skills", "codex-worker")), false);

  const skillText = fs.readFileSync(skillFile, "utf8");
  assert.match(skillText, /^name:\s*codex-pilot$/m);
  const descMatch = skillText.match(/^description:\s*>-?\n([\s\S]*?)^---$/m);
  assert.ok(descMatch, "SKILL.md frontmatter description missing");
  assert.ok(descMatch[1].trim().length > 0 && descMatch[1].trim().length <= 1024);

  for (const tpl of [
    "implementation-task.md",
    "bugfix-task.md",
    "research-task.md",
    "adversarial-review-task.md",
  ]) {
    assert.equal(fs.existsSync(path.join(root, "skills", "codex-pilot", "references", tpl)), true);
  }

  for (const rel of [
    "plugin.json",
    "skills/codex-pilot/SKILL.md",
    "scripts/run-codex.mjs",
    "scripts/lib/args.mjs",
    "scripts/lib/codex.mjs",
    "scripts/lib/git.mjs",
    "scripts/lib/lock.mjs",
  ]) {
    const body = fs.readFileSync(path.join(root, rel), "utf8");
    assert.doesNotMatch(body, /\/Users\/|C:\\Users\\/i, `Personal path leaked in ${rel}`);
    assert.doesNotMatch(body, /agy-codex-worker|AGY-CODEX-WORKER|codex-worker/, `Stale branding in ${rel}`);
  }
});
