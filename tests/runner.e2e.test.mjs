import assert from "node:assert/strict";
import { ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { acquireCheckoutLock, checkoutLockPath } from "../scripts/lib/lock.mjs";
import { runCodexProcess } from "../scripts/lib/codex.mjs";

const runner = fileURLToPath(new URL("../scripts/run-codex.mjs", import.meta.url));
const thread = "0195aaaa-bbbb-7000-8000-000000000011";
const other = "0195aaaa-bbbb-7000-8000-000000000033";
const read = (file) => fs.readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const check = (res, status = 0) => assert.equal(res.status, status, [res.error, res.stdout, res.stderr].join("\n"));

const mock = String.raw`#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("codex-cli 0.180.0-mock");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  console.log("Logged in using ChatGPT (mock)");
  process.exit(0);
}
const stdinData = fs.readFileSync(0, "utf8");
const { MODE, THREAD, CAPTURE, TMPDIR, NEW_HEAD } = process.env;
if (CAPTURE) fs.writeFileSync(CAPTURE, JSON.stringify({ args, stdinData, cwd: process.cwd() }));
const summary = args[args.indexOf("--output-last-message") + 1];
const emit = (event) => console.log(JSON.stringify(event));
const started = { type: "thread.started", thread_id: THREAD };
if (["worktree", "leak", "clean-worktree"].includes(MODE)) {
  const wt = path.join(TMPDIR, ".mock-worktree-branch");
  execFileSync("git", ["worktree", "add", "--detach", "-q", wt, "HEAD"]);
  if (MODE !== "clean-worktree") {
    fs.appendFileSync(path.join(wt, "dirty.txt"), "isolated edit\n");
    fs.writeFileSync(path.join(wt, "new.txt"), "new in worktree\n");
  }
  started.worktree_path = wt;
  if (MODE === "leak") fs.appendFileSync("dirty.txt", "leaked\n");
}
if (MODE === "fake-path") started.worktree_path = process.cwd();
if (MODE !== "no-thread") emit(started);
switch (MODE) {
  case "fresh":
    fs.appendFileSync("dirty.txt", "codex-edit\n");
    fs.writeFileSync("created.txt", "hello from codex\n");
    break;
  case "rework":
    fs.appendFileSync("created.txt", "rework line 2\n");
    break;
  case "deploy":
    fs.writeFileSync("deploy.log", "simulated deploy ok\n");
    break;
  case "binary":
    fs.writeFileSync("data.bin", Buffer.from([0, 255, 0, 123]));
    fs.writeFileSync("huge.txt", Buffer.alloc(1048577));
    fs.writeFileSync(":literal[1].txt", "literal");
    break;
  case "head":
    execFileSync("git", ["update-ref", "HEAD", NEW_HEAD]);
    break;
  case "salvage":
    emit({ type: "item.completed", item: { type: "agent_message", text: "Salvaged summary from JSONL stream." } });
    break;
  case "split": {
    const buf = Buffer.from(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "中文摘要" } }));
    const at = buf.indexOf("中") + 1;
    process.stdout.write(buf.subarray(0, at));
    process.stderr.write(Buffer.from("错误").subarray(0, 2));
    await delay(80);
    process.stderr.write(Buffer.from("错误").subarray(2));
    await delay(40);
    process.stdout.write(buf.subarray(at));
    process.exitCode = 0;
    break;
  }
  case "fail":
    fs.writeFileSync("partial.txt", "halfway edit\n");
    console.error("Simulated Codex failure on step 2");
    console.error("--task-id disk-full Bearer abc123 sk-testTOKEN123 TOKEN=secretValue ghp_gitSecret xoxb-chatSecret");
    console.error("API_KEY=privateValue DB_PASSWORD='sensitive value' SECRET=hush");
    console.error("Authorization: Basic confidential");
    emit({ type: "turn.failed", error: { message: "boom" } });
    process.exitCode = 17;
    break;
  case "turn-failed":
    emit({ type: "turn.failed", error: { message: "boom" } });
    break;
  case "hold":
    for (let i = 0; i < 500 && !fs.existsSync(path.join(TMPDIR, "release")); i++) await delay(20);
    break;
  case "timeout":
  case "escaped": {
    const sub = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setTimeout(()=>{},10000)"], {
      detached: MODE === "escaped", stdio: ["ignore", "inherit", "inherit"]
    });
    fs.writeFileSync(path.join(TMPDIR, "descendant"), String(sub.pid));
    await delay(10000);
    break;
  }
}
if (!["split", "salvage", "fail", "turn-failed"].includes(MODE) && summary) {
  fs.writeFileSync(summary, "Mock summary\n");
}
if (!["fail", "turn-failed", "split"].includes(MODE)) {
  emit({ type: "turn.completed", usage: { input_tokens: 120, output_tokens: 45 } });
}
`;

// Use synthetic objects and refs so fixtures never invoke commit hooks or signing tools.
function fixture(t, { unborn = false } = {}) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agy-codex-e2e-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, "repo");
  const tasks = path.join(repo, ".codex-tasks");
  const bin = path.join(tmp, "mock.mjs");
  const capture = path.join(tmp, "capture.json");
  const spec = path.join(tmp, "spec.md");
  const exclude = path.join(repo, ".git/info/exclude");
  fs.mkdirSync(repo);
  fs.writeFileSync(bin, mock, { mode: 0o755 });
  fs.writeFileSync(spec, "# 任务规格\n请更新 dirty.txt 并创建 created.txt。\n");
  const env = {
    PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, TEMP: tmp, TMP: tmp, THREAD: thread, CAPTURE: capture,
    GIT_CEILING_DIRECTORIES: tmp, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull,
    GIT_AUTHOR_NAME: "Synthetic Test", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Synthetic Test", GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (args, input) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env, input }).trim();
  git(["init", "-q", "-b", "main"]);
  function makeHead(msg, parent = null) {
    const person = "Synthetic Test <test@example.com> 1700000000 +0000";
    const tree = git(["write-tree"]);
    return git(["hash-object", "-w", "-t", "commit", "--stdin"],
      `tree ${tree}\n${parent ? "parent " + parent + "\n" : ""}author ${person}\ncommitter ${person}\n\n${msg}\n`);
  }
  let base;
  if (!unborn) {
    fs.writeFileSync(path.join(repo, "dirty.txt"), "base\n");
    fs.writeFileSync(path.join(repo, "staged.txt"), "initial\n");
    fs.writeFileSync(path.join(repo, "data.bin"), Buffer.from([0, 1, 2]));
    git(["add", "."]);
    base = makeHead("baseline");
    git(["update-ref", "HEAD", base]);
    fs.appendFileSync(path.join(repo, "dirty.txt"), "user-edit\n");
    fs.appendFileSync(path.join(repo, "staged.txt"), "user-staged\n");
    git(["add", "staged.txt"]);
  }

  function launch(args, overrides = {}) {
    return spawnSync(process.execPath, [runner, ...args], {
      cwd: tmp, encoding: "utf8", env: { ...env, ...overrides }, timeout: 15000,
    });
  }
  const files = (name = "job", dir = tasks) => ({
    summary: path.join(dir, name + "-summary.md"),
    meta: path.join(dir, name + "-meta.json"),
    log: path.join(dir, name + ".log"),
    patch: path.join(dir, name + ".patch"),
  });
  const argv = ({ summary = files().summary, extra = [], binary = bin, workDir = repo } = {}) => [
    "run", "--work-dir", workDir, "--spec-file", spec, "--summary-file", summary,
    ...(binary ? ["--codex-bin", binary] : []), ...extra,
  ];
  const run = (mode, options = {}) => launch(argv(options), { MODE: mode, ...options.env });
  const lock = path.join(tmp, "agy-codex-pilot-" + createHash("sha256").update(repo).digest("hex") + ".lock");
  return { tmp, repo, tasks, bin, capture, spec, exclude, env, git, makeHead, base, launch, files, argv, run, lock };
}

it("setup validates only the explicit binary", (t) => {
  const { launch, bin, tmp } = fixture(t);
  const ok = launch(["setup", "--codex-bin", bin, "--json"]);
  check(ok);
  const report = JSON.parse(ok.stdout);
  assert.equal(report.ready, true);
  assert.equal(report.loggedIn, true);
  assert.equal(report.codexVersion, "codex-cli 0.180.0-mock");
  assert.equal(report.gitAvailable, true);
  const missing = launch(["setup", "--codex-bin", path.join(tmp, "missing"), "--json"]);
  check(missing, 1);
  assert.equal(JSON.parse(missing.stdout).ready, false);
});

it("chooses the first executable on PATH and never probes later candidates", (t) => {
  const { run, bin, tmp, files } = fixture(t);
  const first = path.join(tmp, "codex");
  fs.symlinkSync(bin, first);
  const later = path.join(tmp, "later");
  fs.mkdirSync(later);
  const probe = path.join(tmp, "probed");
  fs.writeFileSync(path.join(later, "codex"), '#!/bin/sh\ntouch "$TMPDIR/probed"\necho 99.0.0\n', { mode: 0o755 });
  const env = { PATH: [tmp, later, process.env.PATH].join(path.delimiter) };
  check(run("audit", { binary: null, env }));
  const meta = json(files().meta);
  assert.equal(meta.codexBin, first);
  assert.equal(meta.codexVersion, "codex-cli 0.180.0-mock");
  check(run("audit", { binary: path.join(tmp, "missing"), env }), 127);
  assert.equal(fs.existsSync(probe), false);
});

it("returns usage exit 2 before launch on ambiguous or invalid arguments", (t) => {
  const { run, launch, capture, tasks } = fixture(t);
  for (const extra of [
    ["--task-id", "--sandbox", "read-only"], ["--resume", "--last"], ["--resume", "name"],
    ["--sandbox", "read-only", "--sandbox=workspace-write"], ["positional"],
    ["--resume", thread, "--no-read-memories"], ["--resume-last", "--read-memories"],
  ]) check(run("fresh", { extra }), 2);
  for (const args of [["typo"], ["setup", "bad"], ["inspect", "a", "b"]]) check(launch(args), 2);
  assert.equal(fs.existsSync(capture), false);
  assert.equal(fs.existsSync(tasks), false);
});

it("rejects protected targets and aliases without changing inputs, stale files or Git settings", (t) => {
  const { run, spec, repo, tmp, capture, files, exclude } = fixture(t);
  const tracked = path.join(repo, "dirty.txt");
  const link = path.join(tmp, "symlink");
  const alias = path.join(tmp, "alias");
  fs.symlinkSync(tracked, link);
  fs.symlinkSync(repo, alias);
  const original = [read(spec), read(tracked), read(exclude)];
  for (const summary of [spec, tracked, link, repo, tmp, path.join(repo, ".git/HEAD"), path.join(alias, "dirty.txt")]) {
    check(run("fresh", { summary }), 2);
  }
  const stale = path.join(tmp, "stale.md");
  fs.writeFileSync(stale, "keep");
  const gitAlias = path.join(tmp, "gitlink");
  fs.symlinkSync(path.join(repo, ".git"), gitAlias);
  for (const extra of [
    ["--log-file", stale], ["--diff-file", link], ["--meta-file", spec],
    ["--meta-file", tracked], ["--meta-file", path.join(gitAlias, "new/unsafe")],
    ["--log-file", path.join(repo, "new/log"), "--diff-file", path.join(alias, "new/log")],
    ["--diff-file", files().meta, "--meta-file", files().meta],
  ]) check(run("fresh", { summary: stale, extra }), 2);
  assert.deepEqual([read(spec), read(tracked), read(exclude)], original);
  assert.equal(read(stale), "keep");
  assert.equal(fs.existsSync(path.join(repo, "new")), false);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.existsSync(capture), false);
});

it("keeps the real index and HEAD, pipes UTF-8 specs and records only net edits with Overlap", (t) => {
  const { run, capture, spec, files, repo, git, base, exclude } = fixture(t);
  const res = run("fresh", { extra: ["--sandbox", "workspace-write", "--effort", "medium"] });
  check(res);
  assert.match(res.stdout, /Status\s+: OK \(exit 0/);
  assert.match(res.stdout, new RegExp("ThreadId : " + thread));
  assert.match(res.stdout, /Overlap\s+: dirty\.txt/);
  assert.match(res.stdout, new RegExp("Rework\\s+: pass --resume " + thread));
  const captured = json(capture);
  assert.equal(captured.stdinData, read(spec));
  assert.ok(captured.args.includes("--no-read-memories"));
  assert.equal(captured.args.at(-1), "-");
  assert.match(read(exclude), /^\.codex-tasks\/$/m);
  assert.equal(fs.existsSync(path.join(repo, ".gitignore")), false);
  assert.equal(git(["rev-parse", "HEAD"]), base);
  assert.equal(git(["diff", "--cached", "--name-only"]), "staged.txt");
  const patch = read(files().patch);
  assert.match(patch, /\+codex-edit/);
  assert.match(patch, /\+hello from codex/);
  assert.doesNotMatch(patch, /staged\.txt|\+user-edit/);
  const meta = json(files().meta);
  assert.equal(meta.status, "completed");
  assert.equal(meta.threadId, thread);
  assert.equal(meta.noReadMemories, true);
  assert.deepEqual(meta.overlap, ["dirty.txt"]);
  assert.deepEqual(meta.changedFiles.sort(), ["created.txt", "dirty.txt"]);
  assert.deepEqual(meta.usage, { input_tokens: 120, output_tokens: 45 });
  assert.equal(meta.diffStatus, "changed");
  assert.equal(meta.diffError, null);
  assert.equal(meta.headChanged, false);
});

for (const exact of [true, false]) {
  it(`includes user edits in Overlap on ${exact ? "UUID resume" : "resume-last"} and preserves flag order`, (t) => {
    const { run, repo, tmp, capture, files } = fixture(t);
    fs.writeFileSync(path.join(repo, "created.txt"), "hello from codex\nuser-edit\n");
    const resume = exact ? ["--resume", thread] : ["--resume-last"];
    const res = run("rework", { extra: ["--add-dir", tmp, ...resume] });
    check(res);
    const { args } = json(capture);
    const index = args.indexOf("resume");
    assert.ok(index > 0);
    for (const flag of ["--cd", "--sandbox", "--add-dir"]) assert.ok(args.includes(flag) && args.indexOf(flag) < index);
    assert.ok(!args.includes("--no-read-memories"));
    if (exact) assert.equal(args.at(-2), thread);
    else assert.equal(args[index + 1], "--last");
    assert.equal(args.at(-1), "-");
    assert.match(read(files().patch), /\+rework line 2/);
    assert.doesNotMatch(read(files().patch), /dirty\.txt|\+user-edit/);
    const meta = json(files().meta);
    assert.equal(meta.resumedFrom, exact ? thread : "--last");
    assert.equal(meta.noReadMemories, false);
    assert.deepEqual(meta.changedFiles, ["created.txt"]);
    assert.deepEqual(meta.overlap, ["created.txt"]);
    assert.match(res.stdout, /Overlap\s+: created.txt/);
  });
}

it("records missing and mismatched captured IDs without inventing a thread", (t) => {
  const { run, files } = fixture(t);
  const extra = ["--resume", other];
  check(run("no-thread", { extra }));
  const missing = json(files().meta);
  assert.equal(missing.threadId, null);
  assert.equal(missing.capturedThreadId, null);
  assert.equal(missing.requestedThreadId, other);
  assert.equal(missing.threadIdMismatch, false);
  const res = run("audit", { extra });
  check(res);
  assert.match(res.stdout, /Warning\s+: Thread ID mismatch/);
  const mismatch = json(files().meta);
  assert.equal(mismatch.threadIdMismatch, true);
  assert.equal(mismatch.capturedThreadId, thread);
  assert.equal(mismatch.threadId, thread);
});

it("skips Git mutation on read-only runs, including external artifacts", (t) => {
  const { run, repo, files, exclude, tmp } = fixture(t);
  const index = path.join(repo, ".git/index");
  const baseline = [read(exclude), fs.statSync(exclude).mtimeMs, fs.statSync(index).mtimeMs, fs.readdirSync(repo)];
  for (const outputs of [files("audit", path.join(tmp, "external")), files()]) {
    const res = run("audit", { summary: outputs.summary, extra: ["--sandbox", "read-only"] });
    check(res);
    assert.match(res.stdout, /skipped: read-only or non-git workspace/);
    assert.equal(json(outputs.meta).diffStatus, "skipped");
    assert.equal(fs.existsSync(outputs.patch), false);
    assert.deepEqual([read(exclude), fs.statSync(exclude).mtimeMs, fs.statSync(index).mtimeMs], baseline.slice(0, 3));
    if (outputs.summary.includes("external")) assert.deepEqual(fs.readdirSync(repo), baseline[3]);
  }
});

it("does not add excludes for external or custom write outputs, keeps artifacts out of snapshots", (t) => {
  const { run, repo, tmp, files, exclude } = fixture(t);
  const baseline = read(exclude);
  for (const dir of [tmp, path.join(repo, "out")]) {
    const outputs = files("audit", dir);
    check(run("audit", { summary: outputs.summary }));
    assert.equal(json(outputs.meta).diffStatus, "clean");
    assert.equal(read(exclude), baseline);
  }
});

it("prints a danger-full-access preflight and passes through extra directories", (t) => {
  const { run, repo, tmp, files, bin } = fixture(t);
  const res = run("deploy", { extra: ["--sandbox", "danger-full-access", "--add-dir", tmp] });
  check(res);
  const header = res.stdout.split("\n")[0];
  for (const part of ["WorkDir=" + repo, "AddDirs=" + JSON.stringify([tmp]), "CodexBin=" + bin, "Sandbox=danger-full-access"]) {
    assert.ok(header.includes(part), header);
  }
  const meta = json(files().meta);
  assert.equal(meta.sandbox, "danger-full-access");
  assert.deepEqual(meta.addDirs, [tmp]);
  assert.deepEqual(meta.changedFiles, ["deploy.log"]);
});

for (const stage of ["add -u", "ls-files --others", "add --", "write-tree", "diff --binary", "diff --stat", "diff --name-only"]) {
  it(`fails loudly and removes the temporary index on git ${stage} failure`, (t) => {
    const { run, tmp, files, lock } = fixture(t);
    const shim = path.join(tmp, "git");
    fs.writeFileSync(shim, `#!/bin/sh
case "$*" in
  "${stage}"*) echo "induced failure" >&2; exit 42 ;;
esac
if [ -n "$GIT_INDEX_FILE" ]; then
  case "$GIT_INDEX_FILE" in
    "$TMPDIR"/agy-codex-pilot-index-*/index) ;;
    *) echo "bad temp index" >&2; exit 43 ;;
  esac
fi
PATH="$REAL_PATH" exec git "$@"
`, { mode: 0o755 });
    const env = { REAL_PATH: process.env.PATH, PATH: tmp + path.delimiter + process.env.PATH };
    const res = run("fresh", { env });
    check(res, 3);
    assert.match(res.stdout, /Diff\s+: FAILED/);
    assert.doesNotMatch(res.stdout, /no workspace changes|Status\s+: OK/);
    const meta = json(files().meta);
    assert.equal(meta.diffStatus, "failed");
    assert.match(meta.diffError, /induced failure/);
    assert.equal(meta.exitCode, 3);
    assert.equal(meta.status, "diff_failed");
    assert.equal(meta.diffFile, null);
    assert.equal(fs.readdirSync(tmp).some((p) => p.startsWith("agy-codex-pilot-index-")), false);
    assert.equal(fs.existsSync(lock), false);
    if (stage === "diff --binary") {
      check(run("fail", { env }), 17);
      assert.equal(json(files().meta).status, "failed");
      assert.equal(json(files().meta).diffStatus, "failed");
    }
  });
}

it("writes a binary patch, captures literal pathspecs and reports oversized files from both snapshots", (t) => {
  const { run, files, repo, git } = fixture(t);
  fs.writeFileSync(path.join(repo, "already-large"), Buffer.alloc(1048577));
  const res = run("binary");
  check(res);
  const meta = json(files().meta);
  assert.match(read(files().patch), /GIT binary patch/);
  git(["apply", "--reverse", "--check", files().patch]);
  assert.deepEqual(meta.skippedUntrackedFiles.sort(), ["already-large", "huge.txt"]);
  assert.deepEqual(meta.changedFiles.sort(), [":literal[1].txt", "data.bin"]);
  assert.match(res.stdout, /huge\.txt/);
});

it("snapshots an unborn branch without a real index", (t) => {
  const { run, files, repo } = fixture(t, { unborn: true });
  const index = path.join(repo, ".git/index");
  assert.equal(fs.existsSync(index), false);
  check(run("audit"));
  assert.equal(json(files().meta).diffStatus, "clean");
  check(run("fresh"));
  const meta = json(files().meta);
  assert.equal(meta.headBefore, null);
  assert.equal(meta.headAfter, null);
  assert.equal(meta.headChanged, false);
  assert.equal(meta.diffStatus, "changed");
  assert.match(read(files().patch), /hello from codex/);
  assert.equal(fs.existsSync(index), false);
});

it("warns when the worker advances HEAD even with identical working files", (t) => {
  const { run, makeHead, base, files } = fixture(t);
  const next = makeHead("simulated worker change", base);
  const res = run("head", { env: { NEW_HEAD: next } });
  check(res);
  const meta = json(files().meta);
  assert.equal(meta.headBefore, base);
  assert.equal(meta.headAfter, next);
  assert.equal(meta.headChanged, true);
  assert.match(res.stdout, /Warning  : HEAD changed during run/);
});

it("checks a real linked worktree, captures its patch and rejects incompatible resume", (t) => {
  const { run, repo, files } = fixture(t);
  const res = run("worktree", { extra: ["--worktree"] });
  check(res);
  assert.match(res.stdout, /isolated in Codex-managed Git worktree/);
  const meta = json(files().meta);
  assert.equal(meta.worktree, true);
  assert.match(meta.worktreePath, /\.mock-worktree-branch$/);
  assert.equal(meta.primaryUntouched, true);
  assert.equal(meta.diffStatus, "worktree_verified");
  assert.deepEqual(meta.changedFiles.sort(), ["dirty.txt", "new.txt"]);
  assert.match(read(meta.diffFile), /\+isolated edit/);
  assert.match(read(meta.diffFile), /\+new in worktree/);
  assert.doesNotMatch(read(path.join(repo, "dirty.txt")), /isolated edit/);
  const bad = run("audit", { extra: ["--worktree", "--resume", thread] });
  check(bad, 2);
  assert.match(bad.stderr, /--worktree cannot be combined/);
});

it("flags primary checkout changes independently of worktree verification", (t) => {
  const { run, files } = fixture(t);
  const res = run("leak", { extra: ["--worktree"] });
  check(res);
  assert.equal(json(files().meta).primaryUntouched, false);
  assert.match(res.stdout, /Primary checkout changed/);
  assert.doesNotMatch(res.stdout, /primary checkout untouched/i);
});

it("never treats a missing worktree path or the primary checkout as verified", (t) => {
  const { run, files } = fixture(t);
  for (const mode of ["audit", "fake-path"]) {
    const res = run(mode, { extra: ["--worktree"] });
    check(res);
    assert.equal(json(files().meta).diffStatus, "unverified_worktree");
    assert.match(res.stdout, /could not be verified automatically/);
    assert.doesNotMatch(res.stdout, /primary checkout untouched|no workspace changes|Rework/);
  }
});

it("rejects concurrent writers before output cleanup, including checkout aliases", async (t) => {
  const { run, tmp, repo, argv, env, capture, lock, files } = fixture(t);
  const writer = spawn(process.execPath, [runner, ...argv()], {
    cwd: tmp, env: { ...env, MODE: "hold" }, stdio: "ignore",
  });
  const done = once(writer, "close");
  try {
    for (let i = 0; i < 300 && !fs.existsSync(capture); i++) await delay(20);
    assert.ok(fs.existsSync(capture));
    const owner = json(lock);
    assert.equal(owner.pid, writer.pid);
    assert.equal(owner.taskId, "job");
    assert.equal(owner.workDir, repo);
    assert.ok(Date.parse(owner.startedAt));
    assert.equal(fs.statSync(lock).mode & 0o777, 0o600);
    const alias = path.join(tmp, "alias");
    fs.symlinkSync(repo, alias);
    const loser = run("fresh", { workDir: alias, extra: ["--task-id", "loser"] });
    check(loser, 4);
    assert.match(loser.stderr, new RegExp("job.*" + writer.pid + ".*--worktree"));
    assert.ok(fs.existsSync(files().log));
    check(run("audit", { summary: files("ro", tmp).summary, extra: ["--sandbox", "read-only"] }));
  } finally {
    fs.writeFileSync(path.join(tmp, "release"), "");
    const [code] = await done;
    assert.equal(code, 0);
  }
  assert.equal(fs.existsSync(lock), false);
  assert.equal(json(files().meta).taskId, "job");
});

it("reclaims a dead writer's lock and releases on failure", (t) => {
  const { run, lock } = fixture(t);
  const dead = spawnSync(process.execPath, ["-e", ""]);
  check(dead);
  fs.writeFileSync(lock, JSON.stringify({ pid: dead.pid, taskId: "stale" }));
  check(run("fail"), 17);
  assert.equal(fs.existsSync(lock), false);
  check(run("audit"));
});

it("times out a process group despite a SIGTERM-resistant descendant holding stdout", (t) => {
  const { run, tmp, files, lock } = fixture(t);
  const start = Date.now();
  const res = run("timeout", { extra: ["--timeout-ms", "600"] });
  check(res, 124);
  assert.ok(Date.now() - start < 8000);
  const pid = Number(read(path.join(tmp, "descendant")));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const meta = json(files().meta);
  assert.equal(meta.status, "timed_out");
  assert.equal(meta.lingeringProcessWarning, false);
  assert.equal(fs.existsSync(lock), false);
});

it("settles even if an escaped descendant keeps the pipes open", async (t) => {
  const { tmp, repo, spec, files } = fixture(t);
  const script = path.join(tmp, "escaped.mjs");
  const pidFile = path.join(tmp, "escaped.pid");
  fs.writeFileSync(script, `
    import { spawn } from "node:child_process";
    import fs from "node:fs";
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},10000)"], {
      detached: true, stdio: ["ignore", "inherit", "inherit"]
    });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    setTimeout(()=>{},10000);
  `);
  const start = Date.now();
  try {
    const result = await runCodexProcess({
      codexBin: process.execPath, args: [script], specFile: spec, workDir: repo, logFile: files("test", tmp).log,
      timeoutMs: 500, killGraceMs: 60, settleMs: 100,
    });
    assert.equal(result.exitCode, 124);
    assert.equal(result.lingeringProcessWarning, true);
    assert.ok(Date.now() - start < 4000);
  } finally {
    if (fs.existsSync(pidFile)) {
      try { process.kill(Number(read(pidFile)), "SIGKILL"); }
      catch (err) { if (err.code !== "ESRCH") throw err; }
    }
  }
});

it("records a log stream error and waits for worker completion", async (t) => {
  const { repo, spec } = fixture(t);
  const result = await runCodexProcess({
    codexBin: process.execPath, args: ["-e", 'console.log(JSON.stringify({type:"thread.started",thread_id:"captured"}))'],
    specFile: spec, workDir: repo, logFile: repo,
  });
  assert.match(result.logWriteError, /EISDIR/);
  assert.equal(result.exitCode, 0);
  assert.equal(result.threadId, "captured");
});

it("salvages the last message, including split UTF-8 stdout, stderr and missing final newline", (t) => {
  const { run, files } = fixture(t);
  const extra = ["--sandbox", "read-only"];
  check(run("salvage", { extra }));
  assert.match(read(files().summary), /Salvaged summary from JSONL stream\./);
  const res = run("split", { extra: [...extra, "--stream-output"] });
  check(res);
  assert.equal(read(files().summary), "中文摘要\n");
  assert.match(res.stdout, /中文摘要/);
  assert.match(res.stderr, /错误/);
  assert.doesNotMatch(read(files().log) + res.stdout + res.stderr, /\uFFFD/);
});

it("fails on turn.failed with a zero process exit", (t) => {
  const { run, files } = fixture(t);
  const res = run("turn-failed");
  check(res, 1);
  const meta = json(files().meta);
  assert.equal(meta.status, "failed");
  assert.equal(meta.exitCode, 1);
  assert.equal(meta.error, "boom");
  assert.match(res.stdout, /Status\s+: FAILED/);
});

it("preserves the worker exit, partial patch and private log while redacting the receipt", (t) => {
  const { run, files } = fixture(t);
  const res = run("fail");
  check(res, 17);
  assert.match(res.stdout, /Status\s+: FAILED \(exit 17/);
  assert.match(res.stdout, /partial changes before failure/);
  assert.match(res.stdout, /Simulated Codex failure on step 2/);
  assert.match(res.stdout, /REDACTED/);
  assert.doesNotMatch(res.stdout, /abc123|testTOKEN123|secretValue|gitSecret|chatSecret|privateValue|sensitive value|hush|confidential/);
  assert.match(read(files().log), /Bearer abc123/);
  assert.equal(fs.statSync(files().log).mode & 0o777, 0o600);
  const meta = json(files().meta);
  assert.equal(meta.status, "failed");
  assert.equal(meta.exitCode, 17);
  assert.equal(meta.error, "boom");
  assert.deepEqual(meta.changedFiles, ["partial.txt"]);
  assert.ok(fs.existsSync(meta.diffFile));
});

it("lists and filters only the current fixture's records via inspect", (t) => {
  const { run, files, launch, repo } = fixture(t);
  check(run("deploy", { summary: files("deploy").summary, extra: ["--sandbox", "danger-full-access"], env: { THREAD: other } }));
  for (let n = 1; n <= 5; n++) {
    check(run("audit", { summary: files("audit-" + n).summary, extra: ["--sandbox", "read-only"] }));
  }
  const inspect = (...args) => launch(["inspect", "--work-dir", repo, ...args]);
  const list = inspect("--json");
  check(list);
  assert.equal(JSON.parse(list.stdout).length, 6);
  for (const filter of [other, "deploy"]) {
    const byId = inspect(filter, "--json");
    check(byId);
    const match = JSON.parse(byId.stdout);
    assert.equal(match.taskId, "deploy");
    assert.equal(match.sandbox, "danger-full-access");
  }
  const table = inspect();
  check(table);
  assert.match(table.stdout, /\| Task ID \| Status \| Sandbox \| Thread ID \|/);
});

if (process.platform === "darwin" || process.platform === "win32") {
  it("hardening: case variants cannot replace tracked files, spec or other outputs", (t) => {
    const { repo, tmp, git, run, spec, capture } = fixture(t);
    const tracked = path.join(repo, "README.md");
    fs.writeFileSync(tracked, "keep tracked contents");
    git(["add", "README.md"]);
    const original = read(spec);
    const alias = path.join(repo, "readme.md");
    check(run("audit", { summary: alias }), 2);
    check(run("audit", { summary: path.join(tmp, "SPEC.md") }), 2);
    check(run("audit", {
      summary: path.join(tmp, "New", "out.md"),
      extra: ["--log-file", path.join(tmp, "new", "OUT.md")],
    }), 2);
    assert.equal(read(tracked), "keep tracked contents");
    assert.equal(read(spec), original);
    assert.equal(fs.existsSync(path.join(tmp, "New")), false);
    fs.unlinkSync(tracked);
    check(run("audit", { summary: alias }), 2);
    assert.equal(fs.existsSync(alias), false);
    assert.equal(fs.existsSync(capture), false);
    const upper = path.join(tmp, "REPO");
    if (fs.existsSync(upper)) assert.equal(checkoutLockPath(repo), checkoutLockPath(upper));
  });
}

it("hardening: failure tail preserves --task-id and disk-full while hiding credentials", (t) => {
  const { run } = fixture(t);
  const res = run("fail");
  check(res, 17);
  assert.match(res.stdout, /--task-id disk-full Bearer \[REDACTED\]/);
  assert.match(res.stdout, /TOKEN=\[REDACTED\]/);
  assert.doesNotMatch(res.stdout, /abc123|testTOKEN123|gitSecret|secretValue/);
});

it("hardening: a clean verified worktree leaves no empty patch", (t) => {
  const { run, files } = fixture(t);
  const res = run("clean-worktree", { extra: ["--worktree"] });
  check(res);
  const meta = json(files().meta);
  assert.equal(meta.diffStatus, "worktree_verified");
  assert.equal(meta.primaryUntouched, true);
  assert.equal(meta.diffFile, null);
  assert.deepEqual(meta.changedFiles, []);
  assert.equal(fs.existsSync(files().patch), false);
});

it("hardening: skipped worktree checks keep Rework for read-only and non-Git tasks", (t) => {
  const { run, files, tmp } = fixture(t);
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(outside);
  for (const opts of [
    { extra: ["--sandbox", "read-only", "--worktree"] },
    { workDir: outside, extra: ["--worktree", "--skip-git-repo-check"] },
  ]) {
    const res = run("audit", opts);
    check(res);
    assert.equal(json(files().meta).diffStatus, "skipped");
    assert.match(res.stdout, /Rework\s+: pass --resume/);
    assert.doesNotMatch(res.stdout, /unverified_worktree|--work-dir null/);
  }
});

it("hardening: spawn error settles without close or timeout", { timeout: 3000 }, async (t) => {
  const { tmp, repo, spec, files } = fixture(t);
  const emit = ChildProcess.prototype.emit;
  t.mock.method(ChildProcess.prototype, "emit", function (event, ...args) {
    if (event === "close") return false;
    return emit.call(this, event, ...args);
  });
  const result = await runCodexProcess({
    codexBin: path.join(tmp, "nonexistent"), args: [], workDir: repo,
    specFile: spec, logFile: files("error", tmp).log, timeoutMs: 0,
  });
  assert.equal(result.exitCode, 127);
  assert.match(result.spawnError, /ENOENT/);
  assert.equal(result.timedOut, false);
});

it("hardening: reaped process group ends timeout before the escalation timer", async (t) => {
  const { tmp, repo, spec, files } = fixture(t);
  const start = Date.now();
  const result = await runCodexProcess({
    codexBin: process.execPath, args: ["-e", "setTimeout(()=>{},10000)"],
    workDir: repo, specFile: spec, logFile: files("timeout", tmp).log,
    timeoutMs: 300, killGraceMs: 4000,
  });
  assert.equal(result.exitCode, 124);
  assert.ok(Date.now() - start < 3000);
  assert.equal(result.lingeringProcessWarning, false);
});

it("hardening: release tolerates ENOENT between inode check and unlink", (t) => {
  const { repo } = fixture(t);
  const file = checkoutLockPath(repo);
  const release = acquireCheckoutLock(repo, { taskId: "race", workDir: repo });
  const unlink = fs.unlinkSync;
  let raced = false;
  t.mock.method(fs, "unlinkSync", (target) => {
    if (target === file) {
      raced = true;
      unlink(target);
    }
    return unlink(target);
  });
  assert.doesNotThrow(release);
  assert.equal(raced, true);
  assert.equal(fs.existsSync(file), false);
});
