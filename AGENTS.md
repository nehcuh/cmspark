# CMspark Agent Configuration

> **Version**: 1.17.1 (keep in lock-step with companion/package.json)
> **Platform**: CMspark Browser Agent

## Architecture Governance

- 先查[权威实现与真实消费者表](docs/architecture-inventory.md)，不要在本文复制模块目录或另起平行实现。
- [ADR-030](docs/adr/030-architecture-entropy-governance.md) 约束每批负例与 Deletion Test；[治理任务池](docs/governance/architecture-entropy-task-pool.md) 决定优先级，[进度记录](docs/governance/architecture-entropy-progress.md) 保存本批证据。
- 版本值只读 `companion/package.json`。设置新版本用 `node scripts/version-lockstep.mjs <x.y.z>`；提交、构建和发布前用 `node scripts/version-lockstep.mjs --check`，不要手工枚举 18 个锚文件。
- 交接时更新 [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) 和[项目记忆](memory/session.md)。分别核对源码分支与提交、[公开发行标签](https://github.com/nehcuh/cmspark/releases)及本机实际加载版本。维护分支发布时按标签核对变更归属。

## Tool Environment

The following development tools are available on this system. Use them when working with the corresponding ecosystems:

- **nvm** (Node Version Manager): When working with Node.js projects, use `nvm use` to switch to the correct Node.js version before running any Node.js commands. Run `nvm ls` to see available versions.
- **uv** (Python package manager): When working with Python projects, **always use `uv` instead of `pip`** for package management.
  - Use `uv run python` or `uv run pytest` to run Python scripts and tests
  - Use `uv add <package>` to install project dependencies
  - Use `uv pip install <package>` for ad-hoc installations
  - Use `uv sync` to sync the project environment

---

## Windows 与跨平台交付

涉及 Windows、原生生命周期或跨平台测试时，先读共享 [Windows 开发与失败定位](docs/windows-development.md)。按原 DoD 亲证原因、核真实消费者与平台边界；不以重复 CI、放宽时限／权限或模型共识替代验收。

## Routing Protocol

`workflows/*.ts`（`phase()` / `log()`）是 **playbook / 历史 DSL，不是执行器**——仓库内没有 runner。活路由是 VibeSOP 与 `.grok/workflows/*.rhai`。可保留 `workflows/` 文件当参考，不要包装成可执行运行时。

1. **Analyze** the user request to determine the task type
2. **Match** against playbooks in `workflows/` (historical; not executed in-repo)
3. Live execution follows VibeSOP / `.grok/workflows/*.rhai`

### 需求设计 Issue-first（锁定 · 2026-08-27）

任何需求设计必须**先**在 GitHub 建 Issue，再写 spec/plan。禁止只在 `docs/superpowers/` 里设计。模板：`.github/ISSUE_TEMPLATE/design.md`。本季余项：#230 冻（F-S-10 / overlay-acl）。T1 #228 已记分，禁扩 outbound profile。语音/会议 #258–#260 已在树上（embedding 仍 experimental）。例外：无新需求的 typo/文档；已有行为的 bugfix。

Playbook categories (not executors):
- `workflows/bridge-*.ts` — bridge/ module fixes and reviews
- `workflows/dev-router.ts` — development task routing (bug-fix / feature / refactor / review)

Custom playbooks may still live as `.ts` in `workflows/` (`meta` + phase comments); they are not a runtime.

## Skills

Run `skill.list` via WebSocket or read `companion/src/skills/` to see available skills.

## Session Lifecycle

When the user signals session end, run `session-end`.

Signals: "that's all for now", "heading out", "收工", "再见", `/session-end`.

Details: read `.claude/docs/session-lifecycle.md` (VibeSOP; not shipped in this repo).

## Quick Commands

When the user types `/dev-*`, map to the matching playbook in `workflows/` (historical DSL, not an executor).

## CMspark-Specific Notes

- Use `read` to load skill files from `companion/src/skills/`
- Use existing tools (read, write, edit, bash) for all operations
- Session management is handled by CMspark; use `/new`, `/resume`, `/fork` commands
- Compaction is automatic — no manual memory flush needed

## MCP Support

- User-facing guide: `docs/mcp.md`
- Troubleshooting: `docs/TROUBLESHOOTING.md#mcp-相关`
- Core implementation: `companion/src/mcp/` (`client.ts`, `manager.ts`, `aggregator.ts`, `transport.ts`, `confirm-cache.ts`)
- UI: `chrome-extension/src/sidepanel/components/McpPanel.tsx`, `McpServerForm.tsx`
- MCP meta tools (`mcp_list_resources`, `mcp_read_resource`, `mcp_get_prompt`) are exposed dynamically based on connected server capabilities — they are NOT in the static `getToolDefinitions()` list.

---
*CMspark Agent v1.17.1*
