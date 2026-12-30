# AGY Codex Pilot

[![Tests](https://github.com/mdwsk88/agy-codex-pilot/actions/workflows/test.yml/badge.svg)](https://github.com/mdwsk88/agy-codex-pilot/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-339933.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#目录结构)

[English](./README.md) | 简体中文

![AGY Codex Pilot — 为 Google Antigravity 打造的纯净、可验收本地 Codex CLI 执行插件](./assets/cover.jpg)

**为 Google Antigravity 打造的纯净、可验收的本地 OpenAI Codex CLI（`codex exec`）执行插件。**

AGY Codex Pilot 让 **Google Antigravity（大脑：规划、写规格、分级独立验收）** 与本机 **OpenAI Codex CLI `0.180+`（双手：编码、排错、只读审计与对抗评审）** 清晰分工，全部采用零第三方依赖的 Node.js ESM 实现，并遵循标准 Antigravity 插件规范。

---

## 核心卖点：四层“纯净调用（Clean Invocation）”

在同一台电脑上同时使用两个 AI 编程工具时，最常见的问题是**旧记忆串味、Git 暂存区被污染、长日志刷爆主对话、快照失败被静默放行**。AGY Codex Pilot 从四层解决这些问题：

1. **记忆与配置纯净（不串味）**
   - 新任务默认传入 `--no-read-memories`，跳过读取 Codex 本地历史记忆，让 Codex 严格按 Antigravity 给出的当前任务单执行（注：该开关仅跳过读取，不保证禁止写入）。
   - 需要“用完即走、不在磁盘留会话 rollout”时可加 `--ephemeral`；如需同时跳过 `$CODEX_HOME/config.toml`（避免加载无关个人 MCP 服务器与启动噪音），可加 `--ignore-user-config`（认证仍使用 `CODEX_HOME`）。
2. **Git 工作区纯净（不脏仓库）**
   - 通过 `os.tmpdir()` 内的临时 `GIT_INDEX_FILE` 拍摄前后快照，绝不修改仓库真实暂存区，默认绝不自动 `git commit`（并校验 `HEAD` 是否被意外移动，写入 `headChanged`）。
   - `--sandbox read-only` 跳过 Git 快照且绝不修改 `.git/info/exclude`；把规格书和输出放在仓库外即可实现**目标仓库零写入**。
   - 输出 `--binary` 二进制兼容净增量 `.patch`，新任务与续跑均检查预存在脏文件 `Overlap`，并将超过 1 MiB 的未跟踪文件记录在 `skippedUntrackedFiles` 中。
3. **主对话上下文纯净（不刷屏）**
   - Codex 完整 JSONL 事件与过程输出静默写入 `0600` 权限 `.log` 文件，主对话只接收精简回执、`--stat` 与摘要路径，不撑爆 Antigravity 上下文。
   - 失败回执末尾 40 行自动对常见凭据（`Bearer`、`sk-`、`ghp_`、`xox*-`、`Authorization:`、`KEY/TOKEN/SECRET/PASSWORD=`）脱敏，且不误伤 `--task-id`、`disk-full` 等正常字段。
4. **并发与验收纯净（不串台、不漏检）**
   - 同检出目录写任务通过独占写锁互斥（[lock.mjs](scripts/lib/lock.mjs)，冲突退出码 `4`），避免并发修改互污 `.patch`；并行开发使用 `--worktree` 并真实校验关联工作树差异（`worktree_verified` + `primaryUntouched`）。
   - Git 快照/差异失败显式报错（退出码 `3`、`diffStatus: "failed"`）；即使退出码为 `0` 但含 `turn.failed` 也会判为失败；参数缺值吞参（如 `--task-id --sandbox read-only`）与 macOS 大小写不敏感路径别名冲突在启动前直接拦截（退出码 `2`）。
   - 从 JSONL 流捕获精确 `threadId`，`--resume` 强制要求标准 UUID，未捕获的 ID 绝不伪造。

---

## 架构与五阶段闭环

```mermaid
flowchart LR
  A["Antigravity (大脑)"] -->|"1. 定义边界与契约"| B[".codex-tasks/task-spec.md"]
  B -->|"2. UTF-8 stdin + 写锁"| C["run-codex.mjs (零依赖 ESM)"]
  C -->|"3. 临时索引拍照"| D["本地 Codex CLI (codex exec 0.180+)"]
  D -->|"JSONL -> 0600 .log + threadId"| C
  C -->|"4. 二进制净增量 .patch + meta.json"| E["Antigravity 分级独立验收"]
  E -->|"发现缺陷 (最多自动 2 轮)"| F["精确 UUID --resume 返工"]
  F --> C
  E -->|"验收通过 (默认不自动提交)"| G["汇报用户确认并同步记忆"]
```

### 自举实战（Dogfooding）
`v1.1.0` 的全部安全加固正是用这套插件自己驱动完成的：我们先用 `read-only` 派发 Codex 对本仓库做对抗式自审，逐行核实抓出的 8 个真实 P0/P1 缺陷（含漏参提权、APFS 大小写别名绕过、进程组超时回收等），再按精确 `threadId` 返工修复，并将全隔离自动化测试从 16 项扩充到 **53 项**。

---

## 环境要求

- **Google Antigravity**（`agy` CLI / 桌面端）
- **OpenAI Codex CLI `0.180+`** 且已完成登录（`codex login`）
- **Node.js `>= 20`**（零第三方 npm 依赖）
- **Git**

---

## 安装与验证

### 1. 全局安装（推荐）

```bash
git clone https://github.com/mdwsk88/agy-codex-pilot.git
agy plugin install ./agy-codex-pilot
```

### 2. 单项目安装

```bash
mkdir -p /path/to/your-repo/.agents/plugins
cp -r ./agy-codex-pilot /path/to/your-repo/.agents/plugins/agy-codex-pilot
```

### 3. 自检与离线测试

```bash
# 检查本机 Codex CLI、登录状态与 Git
node ~/.gemini/config/plugins/agy-codex-pilot/scripts/run-codex.mjs setup

# 运行全套离线单元测试 + 隔离合成 Git 仓库端到端测试（不消耗 API 额度）
node --test tests/*.test.mjs

# 用官方 CLI 严格校验插件清单
agy plugin validate --strict .
```

### 停用与卸载

```bash
agy plugin disable agy-codex-pilot
agy plugin uninstall agy-codex-pilot
```

---

## 日常对话用法（在 Antigravity 里直接说人话）

- **功能开发 / 重构（`workspace-write`）**：“按刚定的方案，**让 Codex 写代码**实现限流中间件，完成后你帮我独立审 `.patch` 并跑测试。”
- **缺陷修复（`workspace-write`）**：“这个接口偶发 500，**派给 Codex 定位修复**并补回归测试。”
- **只读审计（`read-only`）**：“**用 Codex 只读模式审一下**当前仓库的并发和安全隐患。”
- **对抗式方案挑刺（`read-only`）**：“动工前，**让 Codex 对这套技术方案做一次对抗式评审**。”
- **独立分支隔离开发（`--worktree`）**：“**用 worktree 隔离让 Codex** 试做这次重构，不要动我当前分支。”
- **部署 / 联网 / 全权限任务（`danger-full-access`）**：三档官方沙箱（`read-only`、`workspace-write`、`danger-full-access`）全部原生支持、不做硬封锁；外部或生产部署前由 Skill 引导先向你确认目标与目录，并在启动前打印预检头信息。

---

## CLI 常用命令

```bash
# 环境自检
node scripts/run-codex.mjs setup [--codex-bin <path>] [--json]

# 派发新任务（默认 --sandbox workspace-write + --no-read-memories）
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /abs/path/to/repo/.codex-tasks/001-spec.md \
  --summary-file /abs/path/to/repo/.codex-tasks/001-summary.md \
  --sandbox workspace-write \
  --effort medium

# 极致纯净的无状态只读审计（不读记忆、不留会话、跳过个人 config.toml、仓库零写入）
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /tmp/audit-spec.md \
  --summary-file /tmp/audit-summary.md \
  --sandbox read-only \
  --ephemeral \
  --ignore-user-config

# 在独立 Git worktree 中执行
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /abs/path/to/repo/.codex-tasks/002-spec.md \
  --summary-file /abs/path/to/repo/.codex-tasks/002-summary.md \
  --sandbox workspace-write \
  --worktree

# 按精确 thread UUID 续跑返工
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /abs/path/to/repo/.codex-tasks/001-rework-1.md \
  --summary-file /abs/path/to/repo/.codex-tasks/001-rework-1-summary.md \
  --sandbox workspace-write \
  --resume "<thread-uuid>"

# 查看项目历史任务及 threadId
node scripts/run-codex.mjs inspect --work-dir /abs/path/to/repo [--json]
```

### 退出码说明

| 退出码 | 含义 |
| --- | --- |
| `0` | Codex 执行成功且快照/差异验证（如启用）通过 |
| `2` | 参数错误、选项冲突或输出路径不安全 |
| `3` | Codex 返回 `0`，但 Git 快照或差异验证失败（`diffStatus: "failed"`） |
| `4` | 同一检出目录已有活跃写任务（并行改动请加 `--worktree`） |
| `124` | 超出 `--timeout-ms`（已按 POSIX 进程组终止） |
| `127` | 未找到或无法启动 `codex` 可执行文件 |
| 其他 | 保留 Codex CLI 原非零退出码（若退出 `0` 但含 `turn.failed` 则返回 `1`） |

---

## 目录结构

```text
agy-codex-pilot/
├── plugin.json                                     # Antigravity 插件清单
├── LICENSE                                         # MIT 开源协议
├── README.md / README_ZH.md                        # 中英文说明文档
├── CHANGELOG.md / CONTRIBUTING.md                  # 更新日志与贡献指南
├── assets/
│   ├── logo.svg                                    # 插件图标
│   └── cover.jpg                                   # README 首页与社交分享封面图
├── .github/workflows/
│   └── test.yml                                    # GitHub Actions CI (Ubuntu/macOS, Node 20/22)
├── skills/
│   └── codex-pilot/
│       ├── SKILL.md                                # Antigravity 五阶段主 Skill
│       └── references/
│           ├── implementation-task.md              # 功能实现模板
│           ├── bugfix-task.md                      # 缺陷修复模板
│           ├── research-task.md                    # 只读审计模板
│           └── adversarial-review-task.md          # 对抗式评审模板
├── scripts/
│   ├── run-codex.mjs                               # CLI 入口 (setup / run / inspect)
│   └── lib/
│       ├── args.mjs                                # 严格参数解析与 Codex 0.180+ 命令构造
│       ├── codex.mjs                               # PATH 优先探测、UTF-8 流式解码、进程组超时
│       ├── git.mjs                                 # 临时索引快照、二进制 diff 与 HEAD 校验
│       └── lock.mjs                                # 检出目录原子写锁与失效锁防竞态回收
└── tests/
    ├── args.test.mjs                               # 参数、UUID 与打包规范单元测试
    └── runner.e2e.test.mjs                         # 隔离合成 Git 仓库端到端回归测试
```

---

## 平台支持与边界说明

- **macOS**：已完整端到端验证（含 APFS 大小写不敏感路径保护与 POSIX 进程组超时回收）。
- **Linux**：由 GitHub Actions CI 覆盖（`ubuntu-latest`，Node 20 & 22）。
- **Windows**：实验性支持（进程组回收与 `0600` 文件权限语义与 POSIX 有差异）。
- **诚实的验证边界**：
  - 净增量 `.patch` 反映前后两次快照间的可见变化；临时快照产生的松散 Git 对象在 GC 前可能留在本地对象库；`.gitignore` 忽略文件及 > 1 MiB 的未跟踪文件不进入补丁（超大未跟踪文件会列在 `skippedUntrackedFiles` 中）。
  - 自动脱敏仅作用于失败回执末尾 40 行，原始 `.log` 与 `-meta.json` 仍应按敏感文件保管。

---

## 致谢

最初的轻量化思路（Antigravity 大脑 + Codex CLI 双手、零提交树快照、静默日志分流）受 [`lbc9168/antigravity-codex-worker`](https://github.com/lbc9168/antigravity-codex-worker)（MIT）启发。**AGY Codex Pilot** 在此基础上完成了面向 Codex CLI `0.180+` 的原生 Antigravity 插件与零依赖 Node.js ESM 重构，补齐了纯净调用默认配置、防提权/防误删安全守卫、同目录写锁、关联 worktree 校验、进程组超时回收以及 53 项全隔离自动化测试。

## 开源协议

[MIT](./LICENSE)
