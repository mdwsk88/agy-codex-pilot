import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { StringDecoder } from "node:string_decoder";

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveCodexBin(explicitBin = "") {
  if (explicitBin) {
    const resolved = path.resolve(explicitBin);
    return isExecutable(resolved) ? resolved : null;
  }
  const dirs = [
    ...(process.env.PATH || "").split(path.delimiter),
    path.join(os.homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const dir of dirs) {
    if (!dir) continue;
    const full = path.resolve(dir, "codex");
    if (isExecutable(full)) return full;
  }
  return null;
}

export function getCodexVersion(codexBin) {
  const res = spawnSync(codexBin, ["--version"], { encoding: "utf8", timeout: 5000 });
  if (res.error || res.status !== 0) {
    return {
      ok: false,
      version: null,
      detail: res.error ? String(res.error.message) : (res.stderr || "").trim(),
    };
  }
  return { ok: true, version: res.stdout.trim(), detail: res.stdout.trim() };
}

export function getCodexLoginStatus(codexBin) {
  const res = spawnSync(codexBin, ["login", "status"], {
    encoding: "utf8",
    timeout: 10000,
  });
  const combined = `${res.stdout || ""}${res.stderr || ""}`.trim();
  const loggedIn = res.status === 0 && /logged in/i.test(combined);
  return { loggedIn, detail: combined || (loggedIn ? "Logged in" : "Not logged in") };
}

/**
 * Parse a single JSONL line emitted by `codex exec --json`.
 * Extracts thread_id, turn usage, worktree hints, and last agent_message fallback.
 */
export function parseCodexJsonLine(line, state) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let evt;
  try {
    evt = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (evt.type === "thread.started" && typeof evt.thread_id === "string") {
    state.threadId = evt.thread_id;
  }
  if (typeof evt.worktree_path === "string" && evt.worktree_path) {
    state.worktreePath = evt.worktree_path;
  }
  if (!state.threadId && typeof evt.thread_id === "string") {
    state.threadId = evt.thread_id;
  }
  if (evt.type === "turn.completed" && evt.usage && typeof evt.usage === "object") {
    state.usage = evt.usage;
  }
  if (
    evt.type === "item.completed" &&
    evt.item &&
    evt.item.type === "agent_message" &&
    typeof evt.item.text === "string"
  ) {
    state.lastAgentMessage = evt.item.text;
  }
  if (evt.type === "turn.failed") {
    state.turnError = (typeof evt.error === "string" ? evt.error : evt.error?.message) || "turn.failed";
  }
}

export function runCodexProcess({
  codexBin, args, workDir, specFile, logFile,
  useJsonStream = true, streamOutput = false, timeoutMs = 0,
  killGraceMs = 2000, settleMs = 1500,
}) {
  return new Promise((resolve) => {
    const specContent = fs.readFileSync(specFile, "utf8");
    const logStream = fs.createWriteStream(logFile, { flags: "w", encoding: "utf8", mode: 0o600 });
    const parsed = {
      threadId: null,
      worktreePath: null,
      usage: null,
      lastAgentMessage: null,
      turnError: null,
      spawnError: null,
      logWriteError: null,
      lingeringProcessWarning: false,
    };
    logStream.on("error", (err) => { parsed.logWriteError = err.message; });
    const posix = process.platform !== "win32";
    const child = spawn(codexBin, args, {
      cwd: workDir,
      stdio: ["pipe", "pipe", "pipe"],
      detached: posix,
    });

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let stdoutBuf = "";
    let timedOut = false;
    let finished = false;
    let closed = false;
    let timer;
    let escalation;
    let deadline;

    function consume(text, stdout) {
      if (!text) return;
      if (!logStream.destroyed) logStream.write(text);
      if (streamOutput) (stdout ? process.stdout : process.stderr).write(text);
      if (stdout && useJsonStream) {
        const lines = (stdoutBuf + text).split(/\r?\n/);
        stdoutBuf = lines.pop();
        for (const line of lines) parseCodexJsonLine(line, parsed);
      }
    }

    function finish(code, signal) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(escalation);
      clearTimeout(deadline);
      consume(stdoutDecoder.end(), true);
      consume(stderrDecoder.end(), false);
      if (stdoutBuf.trim()) parseCodexJsonLine(stdoutBuf, parsed);
      const report = () => {
        let exitCode = code ?? (signal ? 128 : 1);
        if (exitCode === 0 && parsed.turnError) exitCode = 1;
        if (parsed.spawnError) exitCode = 127;
        if (timedOut) exitCode = 124;
        resolve({ exitCode, timedOut, ...parsed });
      };
      if (logStream.closed) report();
      else {
        logStream.once("close", report);
        logStream.end();
      }
    }

    function signalGroup(signal) {
      if (posix && child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // Group may already have exited.
        }
      }
      child.kill(signal);
    }

    function groupExited() {
      if (!posix || !child.pid) return true;
      try {
        process.kill(-child.pid, 0);
        return false;
      } catch (err) {
        return err.code === "ESRCH";
      }
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        signalGroup("SIGTERM");
        // Keep escalation armed even if the leader exits and a descendant closed its pipes.
        escalation = setTimeout(() => {
          if (!closed || !groupExited()) signalGroup("SIGKILL");
          if (closed) return finish();
          deadline = setTimeout(() => {
            parsed.lingeringProcessWarning = true;
            for (const stream of child.stdio) stream?.destroy();
            child.unref();
            finish();
          }, settleMs);
        }, killGraceMs);
      }, timeoutMs);
    }

    child.stdout.on("data", (chunk) => consume(stdoutDecoder.write(chunk), true));
    child.stderr.on("data", (chunk) => consume(stderrDecoder.write(chunk), false));
    child.once("error", (err) => {
      parsed.spawnError = err.message;
      consume(`\n[AGY-CODEX-PILOT] Spawn error: ${err.message}\n`, false);
      finish(127, null);
    });
    child.once("close", (code, signal) => {
      closed = true;
      if (!timedOut || deadline || groupExited()) finish(code, signal);
    });
    child.stdin.on("error", () => {
      // EPIPE is expected if Codex exits before reading stdin.
    });
    child.stdin.end(specContent, "utf8");
  });
}
