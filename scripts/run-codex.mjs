#!/usr/bin/env node
/**
 * AGY Codex Pilot — zero-dependency CLI launcher for orchestrating local
 * OpenAI Codex CLI (`codex exec`) cleanly from Google Antigravity.
 *
 * Subcommands:
 *   setup    Verify local Codex CLI binary, login status, and Git
 *   run      Run (or resume by exact thread_id) a spec-driven Codex task
 *   inspect  List recorded `.codex-tasks/*-meta.json` runs and thread IDs
 */
import fs from "node:fs";
import path from "node:path";

import {
  UsageError,
  buildCodexExecArgs,
  companionPath,
  deriveTaskId,
  parseCliArgs,
  validateRunOptions,
} from "./lib/args.mjs";
import {
  getCodexLoginStatus,
  getCodexVersion,
  resolveCodexBin,
  runCodexProcess,
} from "./lib/codex.mjs";
import {
  detectGitRoot,
  gitCommonDir,
  isTracked,
  readHead,
  readHeadTree,
  ensureTasksExcluded,
  gitVersion,
  listDirtyPaths,
  snapshotWorkingTree,
  writeNetDeltaDiff,
} from "./lib/git.mjs";
import { acquireCheckoutLock, LockConflictError } from "./lib/lock.mjs";

function printHelp() {
  process.stdout.write(
    [
      "Usage:",
      "  node run-codex.mjs setup [--codex-bin <path>] [--json]",
      "  node run-codex.mjs run --spec-file <file> --summary-file <file> [options]",
      "  node run-codex.mjs inspect [--work-dir <dir>] [task-id] [--json]",
      "",
      "Run options:",
      "  --work-dir <dir>              Target working directory (default: cwd)",
      "  --spec-file <file>            Task specification Markdown piped via UTF-8 stdin",
      "  --summary-file <file>         Output path for Codex final message (-o)",
      "  --sandbox <mode>              read-only | workspace-write | danger-full-access",
      "                                (default: workspace-write)",
      "  --worktree                    Isolate edits in a Codex-managed Git worktree",
      "  --resume <thread_id>          Resume a prior Codex thread UUID",
      "  --resume-last                 Resume the most recent Codex session in work-dir",
      "  --effort <level>              minimal | low | medium | high | xhigh | max",
      "  --model <model>               Override Codex model (default: inherit config)",
      "  --no-read-memories            Skip local memory reads on fresh runs (default)",
      "  --read-memories               Opt in to Codex local memories",
      "  --ephemeral                   Do not persist Codex session files on disk",
      "  --add-dir <dir>               Extra writable directory (repeatable)",
      "  --image <file>                Attach image file (repeatable)",
      "  --output-schema <file>        JSON Schema file for structured final output",
      "  --skip-git-repo-check         Allow running outside a Git repository",
      "  --ignore-user-config          Ignore $CODEX_HOME/config.toml",
      "  --log-file <file>             Override companion log path",
      "  --diff-file <file>            Override companion net-delta patch path",
      "  --meta-file <file>            Override companion metadata JSON path",
      "  --task-id <id>                Override task identifier",
      "  --timeout-ms <ms>             Optional hard execution timeout in milliseconds",
      "  --stream-output               Mirror raw stdout/stderr in addition to log file",
      "  --no-json                     Disable --json JSONL stream capture",
      "  --codex-bin <path>            Explicit codex executable path",
      "",
    ].join("\n")
  );
}

function cmdSetup(opts) {
  const codexBin = resolveCodexBin(opts.codexBin);
  const gitVer = gitVersion();
  const report = {
    codexBin,
    codexAvailable: Boolean(codexBin),
    codexVersion: null,
    loggedIn: false,
    authDetail: "",
    gitAvailable: Boolean(gitVer),
    gitVersion: gitVer,
    ready: false,
  };

  if (codexBin) {
    const ver = getCodexVersion(codexBin);
    report.codexVersion = ver.version;
    if (ver.ok) {
      const auth = getCodexLoginStatus(codexBin);
      report.loggedIn = auth.loggedIn;
      report.authDetail = auth.detail;
      report.ready = auth.loggedIn;
    } else {
      report.authDetail = ver.detail;
    }
  } else {
    report.authDetail = "codex executable not found in PATH";
  }

  if (opts.jsonOutput) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.ready ? 0 : 1;
  }

  process.stdout.write(
    [
      "[AGY-CODEX-PILOT] Setup Check",
      `- Codex CLI : ${report.codexAvailable ? `OK (${report.codexVersion} at ${report.codexBin})` : "MISSING"}`,
      `- Codex Auth: ${report.loggedIn ? `OK (${report.authDetail})` : `NOT READY (${report.authDetail})`}`,
      `- Git       : ${report.gitAvailable ? `OK (${report.gitVersion})` : "MISSING"}`,
      `- Ready     : ${report.ready ? "YES" : "NO"}`,
      "",
    ].join("\n")
  );
  return report.ready ? 0 : 1;
}

function cmdInspect(opts) {
  const workDir = path.resolve(opts.workDir);
  const tasksDir = path.join(workDir, ".codex-tasks");
  const filterId = opts.taskId || opts.positionals[0] || "";

  if (!fs.existsSync(tasksDir)) {
    if (opts.jsonOutput) {
      process.stdout.write("[]\n");
    } else {
      process.stdout.write(`[AGY-CODEX-PILOT] No .codex-tasks directory found in ${workDir}\n`);
    }
    return 0;
  }

  const records = fs
    .readdirSync(tasksDir)
    .filter((f) => f.endsWith("-meta.json"))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(tasksDir, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(b.finishedAt || b.startedAt || "").localeCompare(String(a.finishedAt || a.startedAt || "")));

  if (filterId) {
    const match = records.find((r) => r.taskId === filterId || r.threadId === filterId);
    if (!match) {
      process.stderr.write(`[AGY-CODEX-PILOT] Task not found: ${filterId}\n`);
      return 1;
    }
    if (opts.jsonOutput) {
      process.stdout.write(`${JSON.stringify(match, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          `[AGY-CODEX-PILOT] Task ${match.taskId}`,
          `  Status   : ${match.status} (exit ${match.exitCode}, ${match.elapsedSec}s)`,
          `  ThreadId : ${match.threadId || "(none)"}`,
          `  Sandbox  : ${match.sandbox} | Worktree: ${Boolean(match.worktree)}`,
          `  Summary  : ${match.summaryFile}`,
          `  Diff     : ${match.diffFile || "(none)"} (${match.diffStatSummary || match.diffStatus || "unknown"})`,
          `  Log      : ${match.logFile}`,
          "",
        ].join("\n")
      );
    }
    return 0;
  }

  if (opts.jsonOutput) {
    process.stdout.write(`${JSON.stringify(records, null, 2)}\n`);
    return 0;
  }

  if (records.length === 0) {
    process.stdout.write(`[AGY-CODEX-PILOT] No recorded task metadata in ${tasksDir}\n`);
    return 0;
  }

  process.stdout.write("| Task ID | Status | Sandbox | Thread ID | Elapsed | Diff |\n");
  process.stdout.write("|---|---|---|---|---|---|\n");
  for (const r of records.slice(0, 20)) {
    process.stdout.write(
      `| ${r.taskId} | ${r.status} | ${r.sandbox} | ${r.threadId || "-"} | ${r.elapsedSec}s | ${r.diffStatSummary || r.diffStatus || "unknown"} |\n`
    );
  }
  return 0;
}

const ignoreCase = process.platform === "darwin" || process.platform === "win32";
const pathKey = (file) => ignoreCase ? file.toLowerCase() : file;

function inside(dir, file) {
  const rel = path.relative(pathKey(dir), pathKey(file));
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

// Resolve the longest existing prefix without creating an output directory.
function resolveOutput(file) {
  const target = fs.lstatSync(file, { throwIfNoEntry: false });
  if (target && (!target.isFile() || target.isSymbolicLink() || target.nlink > 1)) {
    throw new UsageError(`Unsafe output target (directory, link or special file): ${file}`);
  }
  let parent = path.dirname(file);
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  const canonicalParent = fs.realpathSync.native(parent);
  if (!fs.statSync(canonicalParent).isDirectory()) throw new UsageError(`Not a directory: ${parent}`);
  const resolved = target ? fs.realpathSync.native(file) : path.join(canonicalParent, path.relative(parent, file));
  return { resolved, canonicalParent };
}

function validateOutputs(paths, specFile, workDir, gitRoot) {
  const checked = [];
  const roots = new Map();
  const common = gitRoot && gitCommonDir(gitRoot);
  for (const file of paths) {
    const { resolved, canonicalParent } = resolveOutput(file);
    if (pathKey(resolved) === pathKey(specFile) || pathKey(resolved) === pathKey(workDir) ||
        [file, resolved].some((p) => p.toLowerCase().split(path.sep).includes(".git")) ||
        (common && inside(common, resolved))) {
      throw new UsageError(`Output conflicts with a protected path: ${file}`);
    }
    if (checked.some((other) => inside(other, resolved) || inside(resolved, other))) {
      throw new UsageError(`Conflicting output paths: ${file}`);
    }
    // External output directories may themselves be in a different checkout.
    if (!roots.has(canonicalParent)) roots.set(canonicalParent, detectGitRoot(canonicalParent));
    const root = roots.get(canonicalParent);
    if ((root && isTracked(root, resolved, ignoreCase)) ||
        (gitRoot && root !== gitRoot && inside(gitRoot, resolved) && isTracked(gitRoot, resolved, ignoreCase))) {
      throw new UsageError(`Output is Git-tracked: ${file}`);
    }
    checked.push(resolved);
  }
  return checked;
}

function prepareRun(opts) {
  validateRunOptions(opts);
  try {
    const workDir = fs.realpathSync.native(opts.workDir);
    const specFile = fs.realpathSync.native(opts.specFile);
    if (!fs.statSync(workDir).isDirectory()) throw new UsageError(`Invalid WorkDir: ${workDir}`);
    const spec = fs.statSync(specFile);
    if (!spec.isFile() || spec.size === 0) throw new UsageError(`Invalid or empty SpecFile: ${specFile}`);

    const gitRoot = detectGitRoot(workDir);
    const summary = path.resolve(opts.summaryFile);
    const outputs = validateOutputs([
      summary,
      path.resolve(opts.logFile || companionPath(summary, ".log")),
      path.resolve(opts.diffFile || companionPath(summary, ".patch")),
      path.resolve(opts.metaFile || companionPath(summary, "-meta.json")),
    ], specFile, workDir, gitRoot);
    const [summaryFile, logFile, diffFile, metaFile] = outputs;
    const taskId = opts.taskId || deriveTaskId(summaryFile, specFile);
    return { ...opts, taskId, workDir, gitRoot, specFile, outputs, summaryFile, logFile, diffFile, metaFile };
  } catch (err) {
    if (err instanceof UsageError) throw err;
    throw new UsageError(`Cannot validate task paths: ${err.message}`);
  }
}

async function cmdRun(raw) {
  const opts = prepareRun(raw);
  const { workDir, gitRoot, taskId, sandbox, worktree } = opts;
  const codexBin = resolveCodexBin(opts.codexBin);
  if (!codexBin) {
    process.stderr.write("[AGY-CODEX-PILOT] Could not locate `codex` executable.\n");
    return 127;
  }
  const startedAt = new Date().toISOString();
  const release = sandbox !== "read-only" && !worktree
    ? acquireCheckoutLock(gitRoot || workDir, { taskId, workDir, startedAt })
    : null;
  try {
    return await executeRun(opts, codexBin, startedAt);
  } finally {
    release?.();
  }
}

function snapshot(root, outputs, skipped) {
  const result = snapshotWorkingTree(root, undefined, outputs);
  for (const file of result.skippedUntrackedFiles) skipped.add(file);
  if (!result.ok) throw new Error(result.error);
  return result.tree;
}

function verifiedWorktree(opts, hint) {
  if (!hint || !opts.gitRoot) return null;
  try {
    const root = fs.realpathSync.native(path.resolve(opts.workDir, hint));
    if (root === opts.gitRoot || detectGitRoot(root) !== root) return null;
    if (gitCommonDir(root) !== gitCommonDir(opts.gitRoot)) return null;
    listDirtyPaths(root); // Require a readable checkout, not just a reported path.
    return root;
  } catch {
    return null;
  }
}

async function executeRun(opts, codexBin, startedAt) {
  const { workDir, gitRoot, taskId, specFile, outputs, summaryFile, logFile, diffFile, metaFile } = opts;
  const shouldSnapshot = Boolean(gitRoot && opts.sandbox !== "read-only");
  const codexArgs = buildCodexExecArgs(opts);
  if (opts.sandbox === "danger-full-access") {
    process.stdout.write(`[AGY-CODEX-PILOT] Preflight: WorkDir=${workDir} AddDirs=${JSON.stringify(opts.addDirs)} CodexBin=${codexBin} Sandbox=danger-full-access\n`);
  }
  const codexVersion = getCodexVersion(codexBin).version;
  for (const file of outputs) fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const file of [summaryFile, logFile, diffFile]) fs.rmSync(file, { force: true });

  const skipped = new Set();
  let preDirty = [];
  let beforeTree;
  let headBefore = null;
  let headAfter = null;
  let headChanged = false;
  let primaryUntouched = null;
  let diffStatus = shouldSnapshot && opts.worktree ? "unverified_worktree" : "skipped";
  let diffError = null;
  let delta;
  try {
    if (gitRoot) headBefore = readHead(gitRoot);
    if (shouldSnapshot) {
      if (outputs.some((file) => inside(path.join(gitRoot, ".codex-tasks"), file))) {
        if (!ensureTasksExcluded(gitRoot)) throw new Error("Cannot resolve Git exclude file");
      }
      preDirty = listDirtyPaths(gitRoot);
      beforeTree = snapshot(gitRoot, outputs, skipped);
    }
  } catch (err) {
    diffError = err.message;
  }

  const startMs = Date.now();
  const result = await runCodexProcess({
    codexBin, args: codexArgs, workDir, specFile, logFile,
    useJsonStream: opts.useJsonStream, streamOutput: opts.streamOutput, timeoutMs: opts.timeoutMs,
  });
  const elapsedSec = Math.max(0, Math.round((Date.now() - startMs) / 1000));
  const finishedAt = new Date().toISOString();

  if (result.lastAgentMessage && !fs.statSync(summaryFile, { throwIfNoEntry: false })?.size) {
    fs.writeFileSync(summaryFile, `${result.lastAgentMessage}\n`, "utf8");
  }

  try {
    if (gitRoot) {
      headAfter = readHead(gitRoot);
      headChanged = headBefore !== headAfter;
    }
    if (shouldSnapshot && !diffError) {
      const afterTree = snapshot(gitRoot, outputs, skipped);
      if (opts.worktree) {
        primaryUntouched = beforeTree === afterTree && !headChanged;
        const root = verifiedWorktree(opts, result.worktreePath);
        if (root) {
          result.worktreePath = root;
          // Compare with this worktree's HEAD, including eligible untracked files.
          const tree = snapshot(root, outputs, skipped);
          delta = writeNetDeltaDiff(root, readHeadTree(root), tree, diffFile);
          diffStatus = "worktree_verified";
        }
      } else {
        delta = writeNetDeltaDiff(gitRoot, beforeTree, afterTree, diffFile, preDirty);
        diffStatus = delta.hasChanges ? "changed" : "clean";
      }
      if (delta && !delta.ok) diffError = delta.error;
    }
  } catch (err) {
    diffError ??= err.message;
  }
  if (shouldSnapshot && diffError) diffStatus = "failed";
  const failedDiff = diffStatus === "failed";
  const exitCode = result.exitCode || (failedDiff ? 3 : 0);
  const status = result.timedOut ? "timed_out" : result.exitCode ? "failed" : failedDiff ? "diff_failed" : "completed";
  const capturedThreadId = result.threadId || null;
  const meta = {
    taskId, status, exitCode, startedAt, finishedAt, elapsedSec,
    threadId: capturedThreadId,
    requestedThreadId: opts.resume || null,
    capturedThreadId,
    threadIdMismatch: Boolean(opts.resume && capturedThreadId && opts.resume !== capturedThreadId),
    worktree: opts.worktree,
    worktreePath: result.worktreePath || null,
    primaryUntouched, headBefore, headAfter, headChanged,
    workDir, gitRoot,
    sandbox: opts.sandbox,
    addDirs: opts.addDirs,
    noReadMemories: !opts.resume && !opts.resumeLast && opts.noReadMemories,
    ephemeral: opts.ephemeral,
    model: opts.model || null,
    effort: opts.effort || null,
    resumedFrom: opts.resume || (opts.resumeLast ? "--last" : null),
    codexBin, codexVersion, codexArgs, specFile,
    summaryFile: fs.existsSync(summaryFile) ? summaryFile : null,
    logFile,
    logWriteError: result.logWriteError,
    lingeringProcessWarning: result.lingeringProcessWarning,
    diffFile: delta?.ok && delta.hasChanges ? diffFile : null,
    diffStatus, diffError,
    skippedUntrackedFiles: [...skipped],
    changedFiles: delta?.changedFiles ?? [],
    diffStatSummary: delta?.statSummary ?? "",
    overlap: delta?.overlap ?? [],
    usage: result.usage,
    error: result.turnError || result.spawnError || null,
  };
  fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  printReceipt(meta, metaFile, delta?.statText);
  return exitCode;
}

function redact(text) {
  return text
    .replace(/(authorization["']?\s*:\s*)[^\r\n]*/gi, "$1[REDACTED]")
    .replace(/\bBearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]")
    .replace(/(?<![\w-])(?:sk-|ghp_|xox[baprs]-)[\w.-]+/gi, "[REDACTED]")
    .replace(/(\b[\w.-]*(?:KEY|TOKEN|SECRET|PASSWORD)\s*=\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,]+)/gi, "$1[REDACTED]");
}

function printReceipt(meta, metaFile, statText) {
  const { taskId, exitCode, elapsedSec, status, threadId, workDir, logFile, diffStatus, diffFile } = meta;
  const lines = [];
  const line = (label, value) => lines.push(`[AGY-CODEX-PILOT] ${label.padEnd(9)}: ${value}`);
  line("Status", `${exitCode ? "FAILED" : "OK"} (exit ${exitCode}${status === "timed_out" ? ", timed out" : ""}, ${elapsedSec}s)`);
  line("TaskId", taskId);
  line("ThreadId", threadId || "(not captured)");
  line("WorkDir", workDir);
  line("Config", `sandbox=${meta.sandbox} | worktree=${meta.worktree} | noReadMemories=${meta.noReadMemories} | ephemeral=${meta.ephemeral} | model=${meta.model || "(default)"} | effort=${meta.effort || "(default)"}`);
  line("Summary", meta.summaryFile || "(warning: not created)");
  line("Log", logFile);
  line("Meta", metaFile);
  if (meta.headChanged) line("Warning", `HEAD changed during run (${meta.headBefore} -> ${meta.headAfter})`);
  if (meta.threadIdMismatch) line("Warning", `Thread ID mismatch (requested ${meta.requestedThreadId}, captured ${threadId})`);
  if (meta.logWriteError) line("Warning", `Log write failed: ${meta.logWriteError}`);
  if (meta.lingeringProcessWarning) line("Warning", "Processes may still be holding pipes after SIGKILL");
  if (meta.skippedUntrackedFiles.length) line("Warning", `Skipped untracked files > 1 MiB: ${meta.skippedUntrackedFiles.join(", ")}`);
  if (meta.primaryUntouched === false) line("Warning", "Primary checkout changed during worktree run");
  if (diffStatus === "failed") {
    line("Diff", `FAILED (${meta.diffError})`);
  } else if (diffStatus === "unverified_worktree") {
    line("Warning", "Worktree edits could not be verified automatically (unverified_worktree)");
  } else if (diffStatus === "skipped") {
    line("Diff", "(skipped: read-only or non-git workspace)");
  } else {
    if (meta.worktree) line("Worktree", `isolated in Codex-managed Git worktree: ${meta.worktreePath}`);
    if (diffFile) {
      line("Diff", `${diffFile} (${exitCode ? "partial changes before failure: " : ""}${meta.diffStatSummary || "recorded"})`);
      if (meta.overlap.length) line("Overlap", `${meta.overlap.join(", ")} (pre-existing uncommitted changes)`);
      if (statText) {
        const stats = statText.split(/\r?\n/);
        lines.push(meta.worktree ? "--- Worktree vs HEAD ---" : "--- Net Delta vs Pre-Run Snapshot ---");
        if (stats.length > 41) stats.splice(40, stats.length - 41, ` ... (see ${diffFile})`);
        lines.push(...stats);
      }
    } else {
      line("Diff", meta.skippedUntrackedFiles.length ? "(no changes in captured files)" : "(no workspace changes)");
    }
  }
  if (!exitCode && threadId && !meta.ephemeral && !meta.threadIdMismatch &&
      diffStatus !== "unverified_worktree") {
    line("Rework", `pass --resume ${threadId}${diffStatus === "worktree_verified" ? " with --work-dir " + meta.worktreePath : ""}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  if (exitCode && !meta.logWriteError && fs.existsSync(logFile)) {
    const log = fs.readFileSync(logFile, "utf8").trimEnd().split(/\r?\n/).slice(-40).join("\n");
    process.stdout.write(`--- Last 40 Lines of Log ---\n${redact(log)}\n`);
  }
}

async function main() {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help || opts.command === "help") {
      printHelp();
      return 0;
    }
    if (opts.command === "setup") return cmdSetup(opts);
    if (opts.command === "inspect") return cmdInspect(opts);
    return await cmdRun(opts);
  } catch (err) {
    if (err instanceof UsageError || err instanceof LockConflictError) {
      process.stderr.write(`[AGY-CODEX-PILOT] ${err.message}\n`);
      return err.exitCode;
    }
    process.stderr.write(`[AGY-CODEX-PILOT] Unexpected error: ${err?.stack || err}\n`);
    return 1;
  }
}

main().then((code) => { process.exitCode = code; });
