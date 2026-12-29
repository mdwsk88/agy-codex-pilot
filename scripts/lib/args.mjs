import path from "node:path";

export const VALID_SANDBOXES = new Set([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);

export const VALID_EFFORTS = new Set([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const VALUE_FLAGS = new Set([
  "work-dir",
  "spec-file",
  "summary-file",
  "log-file",
  "diff-file",
  "meta-file",
  "task-id",
  "sandbox",
  "model",
  "effort",
  "reasoning-effort",
  "resume",
  "image",
  "add-dir",
  "output-schema",
  "codex-bin",
  "timeout-ms",
]);

const BOOL_FLAGS = new Set([
  "resume-last",
  "worktree",
  "ephemeral",
  "read-memories",
  "no-read-memories",
  "skip-git-repo-check",
  "skip-git-check",
  "ignore-user-config",
  "stream-output",
  "no-json",
  "json",
  "help",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.exitCode = 2;
  }
}

export function companionPath(summaryFile, suffix) {
  if (summaryFile.endsWith("-summary.md")) {
    return summaryFile.slice(0, -"-summary.md".length) + suffix;
  }
  if (summaryFile.endsWith(".md")) {
    return summaryFile.slice(0, -".md".length) + suffix;
  }
  return summaryFile + suffix;
}

export function deriveTaskId(summaryFile, specFile) {
  const base = path.basename(summaryFile || specFile || "task");
  return base
    .replace(/-summary\.md$/i, "")
    .replace(/-spec\.md$/i, "")
    .replace(/\.md$/i, "");
}

export function parseCliArgs(argv) {
  const tokens = [...argv];
  let command = "run";
  if (tokens.length > 0 && !tokens[0].startsWith("-")) {
    const first = tokens[0];
    if (first === "run" || first === "setup" || first === "inspect" || first === "help") {
      command = tokens.shift();
    } else {
      throw new UsageError(`Unknown subcommand: ${first}`);
    }
  }

  const opts = {
    command,
    workDir: process.cwd(),
    specFile: "",
    summaryFile: "",
    logFile: "",
    diffFile: "",
    metaFile: "",
    taskId: "",
    sandbox: "workspace-write",
    model: "",
    effort: "",
    resume: "",
    resumeLast: false,
    worktree: false,
    ephemeral: false,
    noReadMemories: true,
    readMemoriesExplicit: false,
    noReadMemoriesExplicit: false,
    skipGitRepoCheck: false,
    ignoreUserConfig: false,
    streamOutput: false,
    useJsonStream: true,
    jsonOutput: false,
    images: [],
    addDirs: [],
    outputSchema: "",
    codexBin: "",
    timeoutMs: 0,
    help: false,
    positionals: [],
  };

  const seen = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    const raw = tokens[i];
    if (raw === "-h" || raw === "--help") {
      opts.help = true;
      continue;
    }
    if (!raw.startsWith("--")) {
      opts.positionals.push(raw);
      continue;
    }

    let flag = raw.slice(2);
    let inlineVal = null;
    const eqIdx = flag.indexOf("=");
    if (eqIdx !== -1) {
      inlineVal = flag.slice(eqIdx + 1);
      flag = flag.slice(0, eqIdx);
    }

    if (VALUE_FLAGS.has(flag)) {
      if (flag === "reasoning-effort") flag = "effort";
      if (seen.has(flag) && flag !== "add-dir" && flag !== "image") {
        throw new UsageError(`Duplicate option: --${flag}`);
      }
      seen.add(flag);
      const val = inlineVal ?? tokens[++i];
      const rejectFlag = inlineVal === null || ["sandbox", "effort", "resume", "task-id"].includes(flag);
      if (!val?.trim() || (rejectFlag && val.startsWith("-"))) {
        throw new UsageError(`Missing value for --${flag}`);
      }
      switch (flag) {
        case "work-dir":
          opts.workDir = val;
          break;
        case "spec-file":
          opts.specFile = val;
          break;
        case "summary-file":
          opts.summaryFile = val;
          break;
        case "log-file":
          opts.logFile = val;
          break;
        case "diff-file":
          opts.diffFile = val;
          break;
        case "meta-file":
          opts.metaFile = val;
          break;
        case "task-id":
          opts.taskId = val;
          break;
        case "sandbox":
          opts.sandbox = val;
          break;
        case "model":
          opts.model = val;
          break;
        case "effort":
          opts.effort = val;
          break;
        case "resume":
          opts.resume = val;
          break;
        case "image":
          opts.images.push(val);
          break;
        case "add-dir":
          opts.addDirs.push(val);
          break;
        case "output-schema":
          opts.outputSchema = val;
          break;
        case "codex-bin":
          opts.codexBin = val;
          break;
        case "timeout-ms": {
          const parsed = Number(val);
          if (!Number.isFinite(parsed) || parsed < 0) {
            throw new UsageError(`Invalid --timeout-ms value: ${val}`);
          }
          opts.timeoutMs = parsed;
          break;
        }
      }
    } else if (BOOL_FLAGS.has(flag)) {
      if (inlineVal !== null) {
        throw new UsageError(`Flag --${flag} does not accept a value`);
      }
      switch (flag) {
        case "resume-last":
          opts.resumeLast = true;
          break;
        case "worktree":
          opts.worktree = true;
          break;
        case "ephemeral":
          opts.ephemeral = true;
          break;
        case "read-memories":
          opts.noReadMemories = false;
          opts.readMemoriesExplicit = true;
          break;
        case "no-read-memories":
          opts.noReadMemories = true;
          opts.noReadMemoriesExplicit = true;
          break;
        case "skip-git-repo-check":
        case "skip-git-check":
          opts.skipGitRepoCheck = true;
          break;
        case "ignore-user-config":
          opts.ignoreUserConfig = true;
          break;
        case "stream-output":
          opts.streamOutput = true;
          break;
        case "no-json":
          opts.useJsonStream = false;
          break;
        case "json":
          opts.jsonOutput = true;
          break;
        case "help":
          opts.help = true;
          break;
      }
    } else {
      throw new UsageError(`Unknown option: --${flag}`);
    }
  }

  if (opts.positionals.length > (command === "inspect" ? 1 : 0)) {
    throw new UsageError(`Unexpected positional argument for ${command}: ${opts.positionals.at(-1)}`);
  }
  if (opts.resume && !UUID.test(opts.resume)) {
    throw new UsageError("--resume requires a thread UUID.");
  }
  if ((opts.resume || opts.resumeLast) && (opts.readMemoriesExplicit || opts.noReadMemoriesExplicit)) {
    throw new UsageError("Memory flags cannot be combined with --resume or --resume-last.");
  }
  return opts;
}

export function validateRunOptions(opts) {
  if (!opts.specFile || !opts.summaryFile) {
    throw new UsageError("--spec-file and --summary-file are required for `run`.");
  }
  if (!VALID_SANDBOXES.has(opts.sandbox)) {
    throw new UsageError(
      `Invalid --sandbox "${opts.sandbox}". Expected one of: ${[...VALID_SANDBOXES].join(", ")}.`
    );
  }
  if (opts.effort && !VALID_EFFORTS.has(opts.effort)) {
    throw new UsageError(
      `Invalid --effort "${opts.effort}". Expected one of: ${[...VALID_EFFORTS].join(", ")}.`
    );
  }
  if (opts.resume && opts.resumeLast) {
    throw new UsageError("Cannot combine --resume <thread_id> with --resume-last.");
  }
  if (opts.readMemoriesExplicit && opts.noReadMemoriesExplicit) {
    throw new UsageError("Cannot combine --read-memories with --no-read-memories.");
  }

  const isResume = Boolean(opts.resume || opts.resumeLast);
  if (opts.worktree) {
    if (isResume) {
      throw new UsageError("--worktree cannot be combined with --resume or --resume-last (Codex CLI restriction).");
    }
    if (opts.ephemeral) {
      throw new UsageError("--worktree cannot be combined with --ephemeral (Codex CLI restriction).");
    }
    if (opts.ignoreUserConfig) {
      throw new UsageError("--worktree cannot be combined with --ignore-user-config (Codex CLI restriction).");
    }
  }
}

/**
 * Construct exact argv for Codex CLI 0.180+ `codex exec`.
 *
 * Official flag-placement guarantees:
 * - `--cd`, `--sandbox`, `--add-dir`, `--color` are placed BEFORE `resume` so
 *   Codex applies overrides to resumed sessions properly.
 * - `--no-read-memories` / `--read-memories` and `--worktree` apply only to new
 *   (non-resume) runs.
 * - `--json`, `--output-last-message`, `--output-schema`, `--model`, `--effort`,
 *   `--image`, `--ephemeral`, `--skip-git-repo-check`, `--ignore-user-config`
 *   are placed before the final `-` stdin prompt marker.
 */
export function buildCodexExecArgs(opts) {
  validateRunOptions(opts);
  const isResume = Boolean(opts.resume || opts.resumeLast);
  const args = [
    "exec",
    "--cd",
    opts.workDir,
    "--sandbox",
    opts.sandbox,
    "--color",
    "never",
  ];

  for (const dir of opts.addDirs) {
    args.push("--add-dir", dir);
  }

  if (isResume) {
    args.push("resume");
    if (opts.resumeLast) {
      args.push("--last");
    }
  } else {
    if (opts.noReadMemories) {
      args.push("--no-read-memories");
    } else if (opts.readMemoriesExplicit) {
      args.push("--read-memories");
    }
    if (opts.worktree) {
      args.push("--worktree");
    }
  }

  if (opts.model) {
    args.push("--model", opts.model);
  }
  if (opts.effort) {
    args.push("--effort", opts.effort);
  }
  if (opts.skipGitRepoCheck) {
    args.push("--skip-git-repo-check");
  }
  if (opts.ephemeral) {
    args.push("--ephemeral");
  }
  if (opts.ignoreUserConfig) {
    args.push("--ignore-user-config");
  }
  if (opts.outputSchema) {
    args.push("--output-schema", opts.outputSchema);
  }
  for (const img of opts.images) {
    args.push("--image", img);
  }
  if (opts.useJsonStream) {
    args.push("--json");
  }
  args.push("--output-last-message", opts.summaryFile);

  if (opts.resume) {
    args.push(opts.resume);
  }
  args.push("-");

  return args;
}
