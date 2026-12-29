import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class LockConflictError extends Error {
  constructor(owner) {
    super(`Checkout locked by task ${owner?.taskId ?? "(unknown)"} (pid ${owner?.pid ?? "unknown"}). Use --worktree for concurrent edits.`);
    this.name = "LockConflictError";
    this.exitCode = 4;
  }
}

export function checkoutLockPath(targetKey) {
  const key = createHash("sha256").update(fs.realpathSync.native(targetKey)).digest("hex");
  return path.join(os.tmpdir(), `agy-codex-pilot-${key}.lock`);
}

function sameFile(file, original) {
  const current = fs.lstatSync(file, { throwIfNoEntry: false });
  return current?.ino === original.ino && current.dev === original.dev;
}

function reclaimDeadOwner(file) {
  const original = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!original) return;
  if (!original.isFile()) throw new LockConflictError();
  let owner;
  try {
    owner = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // Another writer may still be populating the lock.
    throw new LockConflictError();
  }
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0) throw new LockConflictError(owner);
  try {
    process.kill(owner.pid, 0);
    throw new LockConflictError(owner);
  } catch (err) {
    if (err.code !== "ESRCH") throw new LockConflictError(owner);
  }

  // Serialize stale-lock removal and never unlink a replacement writer's inode.
  const guard = `${file}.${original.ino}.reaping`;
  try {
    fs.mkdirSync(guard, { mode: 0o700 });
  } catch (err) {
    if (err.code === "EEXIST") throw new LockConflictError(owner);
    throw err;
  }
  try {
    if (sameFile(file, original)) fs.unlinkSync(file);
  } finally {
    fs.rmdirSync(guard);
  }
}

export function acquireCheckoutLock(targetKey, { taskId, workDir, startedAt = new Date().toISOString() }) {
  const file = checkoutLockPath(targetKey);
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(file, "wx", 0o600);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      reclaimDeadOwner(file);
    }
  }
  const original = fs.fstatSync(fd);
  const release = () => {
    if (!sameFile(file, original)) return;
    try {
      fs.unlinkSync(file);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  };
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, taskId, workDir, startedAt }));
    return release;
  } catch (err) {
    release();
    throw err;
  } finally {
    fs.closeSync(fd);
  }
}
