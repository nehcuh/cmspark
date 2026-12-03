# 架构熵治理进度

GitHub: #935

## 当前状态

- 治理基线：`48abbdf9`；070 实际代码基线：`6244e9e9`；隔离分支：`chore/architecture-governance-070`。
- 既有治理：保留 001–069 批结果，不重建已有 conversation-stream、active-runs、生成投影、版本 SoT 和依赖环门。
- 当前批次：070（本轮编号）— 共享发布 fast-gate 已完成并本地验证；完整发布资产图与上传闭包按任务池后续处理。
- 连续无收益批次：0/3。

## 已完成

### Windows 会议回放、快速对话与 MP4 导出（#980）

工作台在 Mini 创建会议时接收不含会议内容的列表变更通知，返回会议栏目或重新聚焦窗口也会重新读取历史。Windows 复现使用了已打开的工作台和另一个已配对的 Mini 客户端。纪要生成的 Mini 托盘等待时间由后端生成时限派生，收到明确失败会显示原因，回执丢失时先读取已保存的纪要。旧版在 90 秒处超时的调用已有 143.94 秒后成功保存的实证。

Windows 小球、扇形菜单与快捷键均经托盘打开现有快速对话窗口，删除了只在内存里保存消息的 WPF 聊天实现。工作台回放同时读取会议目录和旧浏览器录屏。两个录屏导出入口共用一份转换实现，删除它会让两端各自处理容器、音轨、保存和取消。Mac 原生录制的 MP4 直接复制。

Windows Chrome 验收覆盖工作台与 Mini 的历史 WebM、原格式下载，以及取消后重试。工作台的范围读测试覆盖过期连接、错误来源和文件大小变化。录制回归覆盖服务端提前发放额度而本机尚有八个请求等待回执，以及正常停止时仍有尾段待送。单路四分钟录制保存了 240.17 秒音频、240.38 秒视频。并行运行两个虚拟音源时，一次四分钟录音只收到 206.34 秒音频，成因未确定。

### 桌面界面与会议入口（产品 #957）

界面继续消费既有会议、录音、设置和工作台数据。Chrome 工具栏的设置意图按窗口投递，Mini 在 Windows 上复用托盘的通知生产者。Windows 展示适配器必须分别管理短通知与需用户关闭的详情，以及托盘退出时的子进程清理。删除这层会把生命周期分支散回每一个通知调用点，因此保留一个适配器。

负例覆盖在未收到录制结束回执时尝试收起、正文未保存时尝试离开，以及短通知替换、托盘退出后仍有旧子进程回调。分别由实际会议 UI 工作流和 `windows-tray-notices.test.ts` 验证。[设计评审及实装证据](../design/desktop-957/README.md)

Windows 150% 缩放下捕获到一次鼠标抬起与最后送达的移动事件相差 6 个物理像素。Mini 现在于释放捕获前以抬起事件更新锚点，再保存位置；拖动验收保留原有 3 像素阈值。

- 读懂 Capture / Operate / Confirm / 租手的业务价值与 Chrome 扩展、Companion、原生层关系。
- 核对两个 npm 工程的测试、类型检查、生产构建、CI、Release 和六平台安装器流程。
- 形成热点、重复实现、规范偏离三份清单与前 15 项任务池。
- 确认 OrbStack 可用于 Linux 验证，但不替代 Windows/macOS 原生验收。

## 每批记录

### 070 共享发布 fast-gate

状态：共享快速质量门已实现并完成本地验证；未提交、未发布。完整发布资产图、六平台原生验收和上传闭包不属于本切片。

实现与迁移：

- `scripts/fast-gate.sh` 是唯一组合入口，无新 npm 依赖。它先运行真实 YAML/脚本契约，再复用 `check-architecture-ci.sh` 执行版本 lockstep、架构依赖测试与环检查，随后检查客户端和会议生成物、扩展 UI hygiene，最后执行 Companion 生产依赖 high+ audit 与扩展生产依赖 audit。版本脚本和架构脚本仍是各自权威实现，fast-gate 不复制其文件清单或算法，也不运行两端全量 `npm test` 或生产 build。
- 主 CI `build`、Release `preflight`、Build installers 新增独立 `preflight`、同 workflow 的独立 Chrome ZIP `chrome-extension` job 均执行同一 `bash scripts/fast-gate.sh`。Build installers 的六平台 `desktop` matrix 只声明 `needs: preflight`，不在每个平台重复快速门。独立 Chrome ZIP 在 fast-gate 后显式执行完整扩展 `npm test`、生产 `npm run build`，再按原顺序打包和上传；Companion 安装使用 `ONNXRUNTIME_NODE_INSTALL=skip`。
- 主 CI 和 Release 中已迁入共享入口的独立架构、UI hygiene、生产 audit 步骤被删除，不保留第二份执行清单。主 CI 的扩展全树 informational audit 保留，因为它与生产依赖 gating audit 的范围和失败语义不同。Release 的测试、构建、打包、`release needs: package` 和资产上传步骤未改。
- `Makefile package-chrome-extension` 同时依赖两个安装 stamp，依次运行共享 fast-gate、完整扩展测试、生产 build 和既有 ZIP 打包脚本。快速门因此不会把全量测试暗中重复到主 CI、Release 或 matrix 中，独立扩展包装仍明确拥有完整测试与构建职责。
- `scripts/tests/fast-gate-contract.test.mjs` 通过 Companion 已有的 `js-yaml` 真实解析三个 workflow YAML，验证四个 job 入口、安装顺序、matrix 依赖、共享脚本命令及 Makefile 契约。`windows-ci-feedback-750-contract.mjs` 只投影本批已审查的步骤合并，继续守恒其他历史 CI 门；`release-cpu-install-826.test.ts` 改锁共享 Release 入口，保留原有 CPU 安装负例。

| 前后对比 | 070 前 | 070 后 |
| --- | --- | --- |
| 快速质量门 | 主 CI 分散执行；Release 缺架构与扩展 audit；安装器 matrix 无统一前置门 | 四个 job 调用同一脚本；架构、生成物、UI 与两端生产 audit 命令只有一份组合清单 |
| 六平台安装器 | 每个平台各自安装和构建，没有独立共享 preflight | `desktop needs: preflight`，共享门只跑一次，平台依赖安装与原生打包仍归 matrix |
| 独立 Chrome ZIP | 安装扩展依赖后直接生产 build | 两端锁定安装 + fast-gate + 完整扩展测试 + 生产 build，随后才走原打包/上传 |
| 本地扩展包装 | 只依赖扩展 stamp 和 build | 依赖 Companion/扩展 stamp，并显式执行与独立 ZIP 相同的质量职责 |

Deletion Test（已执行）：

1. 若删除整个共享入口，版本/生成物/架构/UI/audit 的调用清单会重新扩散到主 CI、Release、安装器 preflight、独立 ZIP 和 Makefile，且 matrix 容易逐平台重复；因此保留一个薄组合脚本，而不新增产品运行层。若删除 fast-gate 中的全量测试隔离约束，主 CI 和 Release 会重复两端完整套件；脚本契约明确禁止 `npm test`/`npm run build` 进入 fast-gate。
2. 契约测试共 41 项：1 个真实文件正例和 40 个已实际执行的负例。负例逐项删除 fast-gate/架构脚本的 12 条必需命令，删除四个 job 的共享入口、Companion ORT 控制及两端锁定安装，删除 matrix `needs: preflight`、独立扩展 test/build/package、Makefile 两个 stamp 和四条目标命令；另验证 matrix 重复 fast-gate、恢复旧独立门都会被拒绝。工作流负例先由 `js-yaml` 解析真实 YAML，在内存删除后重新 dump，再调用同一 validator，不能用文本没匹配到制造假失败。
3. 初次两个 Makefile stamp 负例误删了变量定义而非目标依赖，测试正确暴露“负例未实际删除目标”的问题；修正为目标行真实删除后才计入上述 40 个负例。中断续跑又发现：四个 job 的 Companion/扩展安装负例遇到合并的多行 install step 时，会各自删除同一个完整 step。现改为真实解析 YAML 后逐行只删除目标 `npm ci`，断言恰好删除一行，再重新序列化并交给同一 validator，保证两个负例独立有效。完整 Companion 测试此前还发现 #826 旧断言要求 Release 独立 audit，已改为锁共享入口；没有通过保留重复 audit 来迁就旧测试。

中断续跑复核（Node 22.23.4）：

- `node --test scripts/tests/fast-gate-contract.test.mjs`：41/41 通过（1 个真实文件正例、40 个负例）。`node --test scripts/tests/windows-ci-feedback-750.test.mjs`：115/115 通过。
- `node --test scripts/tests/nsis-ci-setup.test.mjs scripts/tests/windows-ci-feedback-750.test.mjs scripts/tests/node-security-runtime-759.test.mjs scripts/tests/native-ci-stages-760.test.mjs`：合计 185/185 通过；`node --import tsx --test tests/release-cpu-install-826.test.ts` 在 `companion/` 下 3/3 通过，其中真实 CPU binding 用例未跳过。
- `bash scripts/fast-gate.sh`：实际通过；版本锚为 1.13.3，930 modules、0 static import cycles、0 cyclic groups；客户端/会议生成物一致，UI hygiene 通过。Companion 生产 audit 报告既有 8 个 moderate，high+ 门通过；扩展生产依赖为 0 vulnerabilities。
- 两端 `npx tsc --noEmit` 均通过；`npm --prefix companion run build` 与 `npm --prefix chrome-extension run build` 均通过。扩展构建仅提示既有 `caniuse-lite` 数据已六个月未更新，没有构建失败。
- `make -n package-chrome-extension` 确认顺序为两个安装 stamp、fast-gate、完整扩展测试、生产 build、既有 ZIP 包装；未为检查 Make 而实际重复全量测试或打包上传。解析 HEAD 与当前 YAML 后逐步比较，Release 的 3 个 upload/release 定义和 Build installers 的 2 个 upload 定义完全一致，`release needs: package` 未改；`git diff --check` 通过。
- 按“不重复全量测试”边界，本续跑没有再次执行两端完整 `npm test`。中断前已有记录保留如下，不重复计作本续跑的新结果：Companion 标准隔离 runner 在 Node 22.23.4 Bookworm 非 root 临时副本中合计 9988 tests、9779 pass、209 skip、0 fail；Chrome 扩展完整测试 2109/2109 通过。临时容器、依赖卷及 APFS 克隆均已清理。
- macOS 直接全套测试不是本批通过证据：本机只有 Command Line Tools，`desktop-workspace-ui-705` 需要完整 Xcode，且宿主机 MCP/native 路径用例有环境失败。中断前完整套件结果来自上述独立 Linux 副本；没有把它表述为 macOS/Windows 原生验收。
- 本续跑临时根 `node_modules`、两个依赖符号链接及 `companion/dist`、`chrome-extension/build`、`.plasmo` 均已清理；主 worktree 的依赖目录和旧 070 worktree 均保留。`companion/picker-failure-evidence/evidence-status.json` 的意外换行变化已还原，与 HEAD 无差异。

未完成边界：完整 19 项发布资产图与自动上传闭包仍未实现；未改变 Release 发布时机。UI hygiene 仍是既有四文件 PR-1 scope，G-006 不在本批顺带扩大。六平台安装器、macOS/Xcode 与 Windows 原生验收留给对应 hosted runners；本批没有产品代码改动、新依赖、提交或发布。额外非发布依赖观察：临时根工具链安装的 audit 显示既有根 lock 的 `js-yaml@4.2.0` 有 high advisory；真实 contract 从 Companion 锁定的 `js-yaml@4.3.2` 加载，根工具链不属于本批两个发布端 production audit 范围，因此未顺带扩大依赖升级。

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
| G-002 | 语音保存可能把同 ID 旧快照当成功，清掉未生效草稿 | 保存目标引擎后注入同 ID、旧字段值的 state | 已修复 #962 |
| G-003 | Side Panel 分支回执可抢走用户后来选择的线程 | A 发起 fork，切到 B，再投递 A 的 `thread.forked` | 已修复 #962 |
| G-004 | 外部 ASR 重复/乱序音频块会被静默写入 | `chunk({seq,pcm})` 不读取 seq；`end` 不核 totalSeq | 已修复 #963 |
| G-005 | 桌面授权可能因 headers 仅顺序不同而错误失效 | 比较 `modelRecipient` 与 desktop `routeIdentity` 序列化 | 已修复 #963 |
| G-006 | UI 规范检查在真实违规文件上仍为绿 | BoardPanel 裸色/9px，但 SCOPE 不含该文件 | 已修复 #964 |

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
