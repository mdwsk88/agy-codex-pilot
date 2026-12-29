import { execFileSync } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_UNTRACKED_BYTES = 1024 * 1024; // 1 MiB

function runGit(cwd, args, { env, input } = {}) {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1", ...env },
      input,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { ok: true, stdout };
  } catch (err) {
    return {
      ok: false,
      status: err.status,
      stdout: err.stdout ? String(err.stdout) : "",
      stderr: err.stderr ? String(err.stderr) : String(err.message),
    };
  }
}

function checkedGit(root, args, env) {
  const result = runGit(root, args, { env });
  if (!result.ok) throw new Error(`git ${args[0]}: ${result.stderr.trim()}`);
  return result.stdout;
}

export function readHead(root) {
  const res = runGit(root, ["rev-parse", "--verify", "HEAD"]);
  if (res.ok) return res.stdout.trim();
  const ref = checkedGit(root, ["symbolic-ref", "-q", "HEAD"]).trim();
  const missing = runGit(root, ["show-ref", "--verify", "--quiet", ref]);
  if (missing.status === 1) return null;
  throw new Error(`git rev-parse HEAD: ${res.stderr.trim()}`);
}

export function readHeadTree(root) {
  return checkedGit(root, ["rev-parse", "--verify", "HEAD^{tree}"]).trim();
}

export function isTracked(root, file, ignoreCase = false) {
  // Native realpath cannot recover the spelling of a deleted tracked file.
  const rel = path.relative(root, file);
  const spec = ignoreCase ? `:(icase,literal)${rel}` : rel;
  const env = ignoreCase ? { GIT_LITERAL_PATHSPECS: "0" } : {};
  const result = runGit(root, ["ls-files", "--error-unmatch", "--", spec], { env });
  if (!result.ok && result.status !== 1) throw new Error(result.stderr.trim());
  return result.ok;
}

export function gitCommonDir(root) {
  return fs.realpathSync.native(path.resolve(root, checkedGit(root, ["rev-parse", "--git-common-dir"]).trim()));
}

export function gitVersion() {
  const res = runGit(process.cwd(), ["--version"]);
  return res.ok ? res.stdout.trim() : null;
}

export function detectGitRoot(workDir) {
  const check = runGit(workDir, ["rev-parse", "--is-inside-work-tree"]);
  if (!check.ok || check.stdout.trim() !== "true") return null;
  const top = runGit(workDir, ["rev-parse", "--show-toplevel"]);
  return top.ok ? top.stdout.trim() : null;
}

export function resolveGitPath(gitRoot, relPath) {
  const res = runGit(gitRoot, ["rev-parse", "--git-path", relPath]);
  if (!res.ok) return null;
  const raw = res.stdout.trim();
  if (!raw) return null;
  return path.isAbsolute(raw) ? raw : path.join(gitRoot, raw);
}

/**
 * Ensure `.codex-tasks/` is listed in `.git/info/exclude` without touching `.gitignore`.
 */
export function ensureTasksExcluded(gitRoot) {
  const excludePath = resolveGitPath(gitRoot, "info/exclude");
  if (!excludePath) return false;
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  const existing = fs.existsSync(excludePath)
    ? fs.readFileSync(excludePath, "utf8")
    : "";
  const lines = existing.split(/\r?\n/);
  if (lines.includes(".codex-tasks/")) return true;
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  fs.appendFileSync(
    excludePath,
    `${prefix}\n# AGY Codex Pilot task artifacts\n.codex-tasks/\n`,
    "utf8"
  );
  return true;
}

/**
 * List currently modified/staged/untracked paths relative to gitRoot.
 */
export function listDirtyPaths(gitRoot) {
  const status = checkedGit(gitRoot, [
    "status",
    "--porcelain",
    "-uall",
    "-z",
  ]);
  const entries = status.split("\0");
  const dirty = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const x = entry[0];
    const filePath = entry.slice(3);
    if (filePath) dirty.add(filePath);
    if ((x === "R" || x === "C") && i + 1 < entries.length) {
      const orig = entries[++i];
      if (orig) dirty.add(orig);
    }
  }
  return [...dirty];
}

/**
 * Capture a zero-commit snapshot of the working tree using a temporary GIT_INDEX_FILE.
 * Never modifies HEAD, branches, or the repository's real staging index.
 */
export function snapshotWorkingTree(gitRoot, maxUntrackedBytes = DEFAULT_MAX_UNTRACKED_BYTES, outputs = []) {
  const skippedUntrackedFiles = [];
  let tempDir;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-codex-pilot-index-"));
    const tmpIdx = path.join(tempDir, "index");
    const realIdx = resolveGitPath(gitRoot, "index");
    if (!realIdx) throw new Error("Cannot resolve Git index");
    if (fs.existsSync(realIdx)) fs.copyFileSync(realIdx, tmpIdx);
    const env = { GIT_INDEX_FILE: tmpIdx };
    // Git initializes an absent index on the first add, including on unborn branches.
    checkedGit(gitRoot, ["add", "-u", "--"], env);
    const untracked = checkedGit(gitRoot, ["ls-files", "--others", "--exclude-standard", "-z"], env);
    const eligible = [];
    const artifacts = new Set(outputs.map((f) => path.relative(gitRoot, f)));
    for (const rel of untracked.split("\0")) {
      if (!rel || artifacts.has(rel)) continue;
      const st = fs.lstatSync(path.join(gitRoot, rel));
      if (st.isFile() && st.size > maxUntrackedBytes) skippedUntrackedFiles.push(rel);
      else if (st.isSymbolicLink() || st.isFile()) eligible.push(rel);
    }
    for (let i = 0; i < eligible.length; i += 200) {
      checkedGit(gitRoot, ["add", "--", ...eligible.slice(i, i + 200)], env);
    }
    const tree = checkedGit(gitRoot, ["write-tree"], env).trim();
    if (!tree) throw new Error("git write-tree returned no tree");
    return { ok: true, tree, skippedUntrackedFiles, error: null };
  } catch (err) {
    return { ok: false, tree: null, skippedUntrackedFiles, error: err.message };
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export function writeNetDeltaDiff(gitRoot, beforeTree, afterTree, diffFile, preDirty = []) {
  const empty = { hasChanges: false, changedFiles: [], overlap: [], statText: "", statSummary: "" };
  try {
    if (!beforeTree || !afterTree) throw new Error("Missing snapshot tree");
    if (beforeTree === afterTree) return { ...empty, ok: true, error: null };
    const diff = (...flags) => checkedGit(gitRoot, [
      "diff", ...flags, "--no-ext-diff", "--no-color", beforeTree, afterTree, "--",
    ]);
    diff("--binary", `--output=${diffFile}`);
    const statText = diff("--stat=100,80").trimEnd();
    const statSummary = statText.split(/\r?\n/).at(-1).trim();
    const changedFiles = diff("--name-only", "-z").split("\0").filter(Boolean);
    const dirtySet = new Set(preDirty);
    return {
      ok: true,
      hasChanges: changedFiles.length > 0,
      changedFiles,
      overlap: changedFiles.filter((f) => dirtySet.has(f)),
      statText,
      statSummary,
      error: null,
    };
  } catch (err) {
    return { ...empty, ok: false, error: err.message };
  }
}
