# 架构熵治理进度

GitHub: #935

## 当前状态

- 基线：`48abbdf9`；隔离分支：`chore/architecture-governance`。
- 既有治理：保留 001–068 批结果，不重建已有 conversation-stream、active-runs、生成投影和依赖环门。
- 当前批次：069（本轮编号）— 版本 SoT 单一入口已完成；完整发布资产 fast-gate 按任务池后续处理。
- 连续无收益批次：0/3。

## 已完成

- 读懂 Capture / Operate / Confirm / 租手的业务价值与 Chrome 扩展、Companion、原生层关系。
- 核对两个 npm 工程的测试、类型检查、生产构建、CI、Release 和六平台安装器流程。
- 形成热点、重复实现、规范偏离三份清单与前 15 项任务池。
- 确认 OrbStack 可用于 Linux 验证，但不替代 Windows/macOS 原生验收。

## 每批记录

### 069 版本 SoT 单一入口

状态：版本 SoT 切片已完成，独立非作者审查在两轮负例后 APPROVE；当前版本保持 1.13.3。完整发布资产 fast-gate 不属于本切片。

实现与迁移：

- `companion/package.json` 是唯一版本值 SoT。`scripts/version-manifest.json` 只登记本批已核对的 18 个版本消费文件、27 个当前锚的位置，不登记版本值；`scripts/version-lockstep.mjs` 以 Node 内置模块提供 `--set <x.y.z>`（也接受位置参数）和 `--check`，没有新依赖。“全部当前锚”以该 manifest 为边界，不声称穷举全仓历史版本字符串或未登记文本。
- 两个 package、两个 lock、CLI fallback、ACP clientInfo、MCP serverInfo、NSIS fallback、随包 `companion/README.txt` 的标题与 Setup/Windows ZIP 文件名，以及 AGENTS/CLAUDE/PRODUCT/README/CHANGELOG/docs 当前锚都由同一实现渲染。`package.sh` 和 `build-windows-exe.ps1` 均实际复制这份 README。JSON 按属性路径定位字符串 token，只改版本值；不重序列化，保留缩进、CRLF/LF 和其他依赖版本。
- 目标版本没有段时只在 `CHANGELOG.md` 和 `docs/release-status.md` 插入空发布准备段；已有所有版本段逐字保留，包括回设到已有正式版本时的 `## 1.8.0` 旧格式标题。发布说明和正式发布状态仍由发布流程维护。
- `check-architecture-ci.sh`、`release-guard.sh`、`package.sh`、`build-windows-exe.ps1` 和包装门均调用共享入口。删除 `package.sh` 的扩展号比较、包装门的 NSIS/扩展独立比较、PS1 的第二套比较以及 CLI 测试的 fallback 旧等值断言；原 `version-lockstep.test.ts` 成为共享入口的薄兼容与行为测试，没有第二份锚清单。CLI 运行时解析与 `--version` 行为测试保留，PS1 既有的本地 `CMSPARK_ALLOW_VERSION_DRIFT=1` 豁免保留。
- `docs/architecture-inventory.md` 新增权威实现入口表；AGENTS.md、CLAUDE.md 只链接 inventory、ADR-030、任务池和 progress。`docs/GOAL.md` 与 CHANGELOG 导言也改为 Companion 单 SoT。

| 前后对比 | 069 前 | 069 后 |
| --- | --- | --- |
| 版本更新 | 按最近一次版本提交手工修改 17 个文件 | companion/package.json 提供值，共享 manifest 提供位置，一个命令同步或检查 |
| 漂移检查 | Companion 测试、包装门、package.sh、PS1 各自覆盖不同子集 | 四个真实调用方执行同一 27 锚检查；旧测试只保留运行时行为与共享入口兼容/负例 |
| 历史与格式 | 全仓替换或 JSON 重写存在误改风险 | 新版本段插入且旧段逐字保留；JSON 仅替换目标 token |

Deletion Test（已执行）：

1. 删除上述重复旧检查而非在其旁边再叠一套检查；随后真实临时副本破坏 MCP 单锚，checker 仍非零并指出文件，release-guard 动态组也在 `CMSPARK_ALLOW_DIRTY=1` 隔离 dirty 原因后拒绝该漂移。删除重复实现没有损失机器门。
2. 在临时副本实际删除 `version-manifest.json`，`--check` 非零并指出 manifest，不能空转假绿。若改为删除 manifest 抽象而在脚本和测试各写一份文件列表，真实副本测试与 release-guard fixture 会重新产生两份清单，因此保留共享 manifest。
3. 若删除整个共享入口，18 个已登记文件又需手工同步，各真实调用方也只能恢复各自比较；复杂性会扩散回调用方，所以入口保留。没有新增产品运行层或改变产品行为。

负例与格式证据：

```text
[version-lockstep] FAIL companion/README.txt: current anchor differs from companion/package.json version 9.9.9
exit=1
[version-lockstep] FAIL companion/src/outbound-mcp/stdio-server.ts: current anchor differs from companion/package.json version 9.9.9
exit=1
```

同一真实临时副本先执行 `--set 9.9.9` 再通过 `--check`；所有 manifest JSON 路径均为 9.9.9，非历史文本没有旧当前号。随包 README 的标题、Setup 文件名、Windows ZIP 文件名分别单独改回 9.9.8，三次 `--check` 均非零并指出 `companion/README.txt`，然后恢复真实同步文本再执行 MCP 单锚负例。测试把四个 JSON 改成双倍缩进和 CRLF 后同步，将新版本 token 还原后与原 fixture 逐字节相等；CHANGELOG 与 release-status 的每个旧版本段（显式包含 1.13.2）逐字相等。另一真实副本回设 `--set 1.8.0`，从裸标题 `## 1.8.0` 到文件末尾的 Buffer 与回设前逐字节相等，没有生成 `## 1.8.0 正式发布`，随后 `--check` 通过。另有预写正式发布段用例，证明四个源码状态投影及 CLAUDE 活切点不会把正式发布写成开发版本。

验证记录：

- `node scripts/version-lockstep.mjs --check`：通过，当前仍为 1.13.3。
- Companion 标准隔离 runner：`version-lockstep`、`cli-version`、`acp-initialize-version` 合计 24/24 通过；其中共享同步/负例/Deletion Test 4 项、CLI 2 项、ACP 18 项。新增用例覆盖随包 README 三锚独立负例和回设 1.8.0 的旧段 Buffer 字节保持。
- `bash scripts/check-architecture-ci.sh`：通过；930 modules，0 static import cycles，0 cyclic groups（含 require/import）。
- `bash scripts/tests/test-package-gates.sh`：macOS 为 176 通过、1 环境失败（缺 `dpkg-deb`）。随后在 OrbStack 的 Node 22.23.4 Bookworm 容器中实跑为 173 通过、1 环境失败；`dpkg-deb` 已可用，但容器没有交互式 user systemd，DEB 安装脚本的 `systemctl --user ...` 序列实际为空，因此不能把该容器结果冒充完整 Linux 桌面包验收。新增 release-guard 单锚漂移用例通过；完整包装门仍由 Ubuntu CI 裁决。
- `npm --prefix companion run build`、`npm --prefix chrome-extension run build`：均通过；两端另跑 `tsc --noEmit` 均通过。依赖用 APFS copy-on-write 克隆自根 worktree，构建输出和依赖写入均发生在本隔离 worktree；本轮克隆依赖、`.test-dist`、`dist`、`build` 与 `.plasmo` 已在验证后清理。
- `CMSPARK_ALLOW_DIRTY=1 CMSPARK_ALLOW_UNTAGGED=1 bash scripts/release-guard.sh`：共享版本检查、HEAD v1.13.3 tag 和空 Unreleased 均通过；这只是本地脏树显式豁免验证，不是发布。
- 首次 PR CI 发现 `node-security-runtime-759` 的真实消费者仍锁定 11 次 SEA Node 调用；共享版本检查新增一次合法调用后为 12。已更新完整调用清单并断言 version-lockstep 恰好一次，13/13 通过；删除该调用会因清单不完整而失败。这个遗漏不计作产品 bug，也不以跳过该 CI 套件处理。
- 第二次 Windows 完整普查的公开 accounting 精确指向 `version-lockstep.test.js:182`：旧版回设测试用 LF 查找裸历史标题，而 Windows 检出是 CRLF。测试已改为读取 fixture 实际 EOL，验证目标仍是历史字节保持而非宿主换行；版本相关 24/24 再次通过。

## 发现的 bug

| 编号 | 影响 | 复现 | 修复批次 |
| --- | --- | --- | --- |
| G-001 | 完整 Release 需要手工补传，可能先公开不完整资产 | Release 仅上传 6 项；19 项需另一 workflow 与手工上传 | 待处理 |
| G-002 | 语音保存可能把同 ID 旧快照当成功，清掉未生效草稿 | 保存目标引擎后注入同 ID、旧字段值的 state | 待处理 |
| G-003 | Side Panel 分支回执可抢走用户后来选择的线程 | A 发起 fork，切到 B，再投递 A 的 `thread.forked` | 待处理 |
| G-004 | 外部 ASR 重复/乱序音频块会被静默写入 | `chunk({seq,pcm})` 不读取 seq；`end` 不核 totalSeq | 待处理 |
| G-005 | 桌面授权可能因 headers 仅顺序不同而错误失效 | 比较 `modelRecipient` 与 desktop `routeIdentity` 序列化 | 待处理 |
| G-006 | UI 规范检查在真实违规文件上仍为绿 | BoardPanel 裸色/9px，但 SCOPE 不含该文件 | 待处理 |

## 待确认

- 是否让 Release 自动等待并上传六平台全部资产；先实现可验证资产图，不贸然改变发布时机。
- release-guard 对 untracked 构建输入的白名单策略。
- 公开聊天协议增加 run/generation ID 的字段形状与旧兼容删除版本。
- 任何删功能、数据迁移、新依赖或新技术方案。

## 最终交付核对

- [ ] 前 15 项完成，或满足停止条件
- [x] 前后对比表
- [ ] 发现的 bug 清单及影响/复现/修复
- [x] “做什么用哪个”权威实现表
- [x] AGENTS.md / CLAUDE.md 指向权威表
- [ ] 三个近期需求的新会话方案实测
- [ ] 每批独立提交、必要审查、PR/CI/标准发布
- [ ] 发布后删除 worktree 和特性分支
