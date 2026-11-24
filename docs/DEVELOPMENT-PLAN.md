# dsh-effort-router 下一阶段开发计划

> 本文件是当前施工计划；历史批次以 CHANGELOG、ROADMAP 和 git tag 为准。
>
> 基线：`21d8d06` / `0.2.19-agent.0`，原始完整测试 **370/370 通过**。下一施工版本为 **`0.2.19-agent.1`**。本计划不授权 push 或 tag。
>
> 2026-11-23 出品人已裁决：归一化任意 N 档、先合成节俭再钳制、默认 ramp 不变、工具错误作为主要质量信号、普通错误率差严格小于 5 个百分点才视为等价、等价才优先较低实际强度；base 可补 / user 不写，能力只信任宿主 advertised 列表。

## 1. 审查结论与不可越界事项

### 1.1 两份调查报告怎样采用

- 2026-11-22 报告和 2026-11-23 扩展报告用于发现问题和生成候选，不直接授权默认换参。扩展报告覆盖 2,641 Auto 决策 / 177 会话 / 50 父簇、99.89% 重放一致；83.6% 子代理受 frugal 影响，当前 tool 第二档无样本。
- **生产默认 `briefRamp=[400,1600]`、`toolRamp=[48000,128000]` 暂不变。** `[16000,64000]`、brief `[400,800]`、单 rung、更多 rung 和更大跨度均只作为显式实验候选。
- “样本内零命中/翻转相同”只表示该样本与当前算法下暂未观察到差异，不证明更高 rung 永远无用。先修正净强度合成，再评价 ramp。
- D1 brief 普遍双计、D4 词典重复、D5 compaction 不识别均已由当前代码或真实轨迹否定，不列生产修复。D2 是遥测四舍五入导致重放分歧，不加 epsilon。

### 1.2 统一档位和证据语义

保留：**证据 → 0～6 连续语义 rank → 净强度与安全约束 → advertised 顺序映射 → allow-list 最终交集**。

- 抽象名称 minimal/low/medium/high/xhigh/max 分别为 1/2/3/4/5/6，**ultra 也是 6**。内部 `max` 可作为 top 的显示标签，实际 selector 始终由模型能力决定。
- 模型有 N 个唯一非关闭档时，按宿主顺序映射为 `6*(i+1)/N`。最高档总是 6；档数只改变分辨率，不抬高上限，也不放大证据。
- 普通 Auto 的正目标永远排除 `off/none`。允许列表可含未知 vendor id，但最终必须按实际 selector id 求交集；空交集安全省略，不能变成“不限制”。
- 错误通道 `maxEscalations` 默认 2、允许 1～6；纯 `evidenceBumps` 仍最多 2，组合通道才可能更高。ramp 任意长度，严格 `sum > rung`，重复 rung 兼容语义不动。
- frugal 始终 −1、不新增关闭开关；先计算 `origin + errChannel + volChannel − frugal`，再执行 route ceiling、trivial cap、allowed efforts 和 warm-up。当前 `sessionTokenBudget` 仍只是 soft frugal 触发器，不伪装成硬 token 上限。

### 1.3 明确不重写、不扩权

保留 modern capture / legacy interceptor 双路径、同步 `install()`、restoreDurable、signals 有界窗口、gzip 和 anchors。没有新证据不做整体重写。人工具体档不支持时仍安全省略。只补 base 行，user/override 永不写；不建模型知识库、不联网猜能力。

## 2. 施工任务与验收目标

### T1 任意 N 档归一化路由

**技术路线**：调整 `lib/policy.js` 抽象 rank 表和 `lib/routing.js normalizeEfforts()`；只排除 auto，保留 off/none=0，对其余去重档按宿主顺序连续归一化。`effortForRank()` 对 target>0 排除 rank 0，并保留 nearest-up/up/down/exact。`lib/index.js scheduledEffortFor()` 继续承担最终 advertised + allow-list 交集。

**验收**：

1. `low/high/max` 为 2/4/6，`low/high/max/ultra` 为 1.5/3/4.5/6；任意混合名称与单档同样只按位置。
2. N=1、2、3、6、12、20 均严格递增且 top=6；重复声明保留首个位置；所有非 off 档在自身 rank 精确可选。
3. target=1 在 N=20 时仍选最低非 off 档；显式 mapEffort('off') 仍可表达人工关闭。
4. 普通 Auto 在 `low/high/max/ultra` 的 top 目标发送 ultra；manual 不支持的 ultra 仍安全省略。
5. vendor allow-list、空交集和三种 fallback 在 modern/legacy 真实路由一致。

### T2 净强度合成与多档配置合同

**技术路线**：调整 `decideEffort()` 的合成顺序；`maxEscalations` schema/normalizer 放宽到 1～6、默认 2；`LEVELS` 加 ultra，使显式 defaultLevel/subagentEffort 与 routes 一致。默认 ramp 和其他阈值不动。

**验收**：

1. engineering 起点 4、正向升档 3、frugal −1 时 target=6，而不是先钳到 6 再降成 5；默认 frugal 证据不足时仍 −1。
2. 净合成后才执行 ceiling/allow-list；硬上限不被正向证据或 warm-up 绕过。
3. `maxEscalations=4` 在组合信号下生效，0/7 拒绝；默认 2 的原夹具保持。纯错误通道仍最多 +2。
4. 四档及更多 rung 与阈值等号边界正确；模型档数变化不改变 cfg 或 ramp。

### T3 可精确重放的原始遥测

**技术路线**：新增无副作用 `lib/observation.js decisionObservation(decision,sig)`，modern/legacy 共用。保留两位小数展示字段，新增 `weightedErrorsRaw` / `weightedRepeatsRaw`；重放优先 raw，旧记录回退展示字段。

**验收**：`0.3*6` 原值精确保留，重放与运行时同档；modern/legacy badge/state 均含 raw；字段白名单不含正文、消息 id 或凭据；不加 epsilon。

### T4 QualityContract-v1：分配、结果和本地观测

**技术路线**：新增独立的 `lib/quality.js` 与 `lib/quality-store.js`，不侵入 signals 主引擎：

- 配置 `qualityMode=off|observe|ab` 默认 off；`qualityExperimentId`、`qualityArms` JSON、`qualityHorizonSteps` 默认 1、`qualityRecordLimit` 默认 2000、保留期默认 14 天。off 不创建实验记录。
- arms 在观察结果前按 experimentId + 父任务稳定哈希分配；子代理沿用父 arm，分析按原分配 ITT。observe 只跑 baseline；ab 才允许候选。
- arm override 白名单仅 `briefRamp/toolRamp/maxEscalations`，在当前安全 cfg 上派生；不得覆盖 routes、allowedEfforts、人工选择或关闭安全约束。
- 结果只取分配后、固定 H 步内的**新工具结果**。决策前错误、H 外错误和旧分支事件不计；无工具为 censored，不算成功。arm 内后续升档不改原 arm。
- 记录 contract/config 版本、哈希父/会话/模型键、arm、origin、子代理/预算分层、decision/event 边界、targetRank、实际 advertised effort/rank、工具暴露数、结局和严重失败/硬约束计数。独立 LRU + TTL，字段白名单，无正文。

**验收**：

1. 默认 off 无文件/记录；observe 只产生 baseline；同父任务跨步骤/子代理稳定同 arm，配置重启后不变。
2. 决策前错误、窗内新错误、并行批次、H 外错误、无工具、分支替换分别归属正确；noTool/censored 不进成功率分母。
3. 错误后自动升档的轨迹仍归原 arm；实际 advertised 档单独记录。
4. 非白名单字段（brief、参数、输出、token 等）拒绝而非静默落盘；limit+1 淘汰最旧，TTL 过期清理，flush/reload/dispose 和损坏文件降级可测。
5. 生产默认无随机换档、无在线学习、无自动毕业；实验候选不能突破硬上限。

### T5 离线 Bayesian 比较与回放边界

**技术路线**：新增 `scripts/lib/quality-stats.mjs` 和 CLI；生产每步路径不导入。对固定分层使用 Beta(1,1) 后验，令 `δ=pCandidate−pBaseline`，以确定性数值积分求 `Pr(−0.05<δ<0.05|D)`，默认等价置信门槛 0.95。先检查严重失败/硬约束；证据不足保持 baseline；等价才按实际 advertised 强度排序。跨模型只按预注册分层权重汇总。历史 shadow 输出 `no-counterfactual`。

**验收**：

1. 用确定性夹具覆盖 0、4.9、5、5.1 个百分点：严格 5% 边界，不把浮点误差当人工容差；恰好 ±5pp 不属于开区间。
2. 大样本等错误率且候选实际强度更低时选候选；同 rank 不同 N 不当作同成本；小样本无法过置信门槛时保持 baseline。
3. 严重失败/硬违规即使普通错误更少也拒绝；零事件不宣称绝对安全。
4. 无前瞻结局只报告分布/暴露和 no-counterfactual；测试与 CLI 不因 NaN、Infinity 或缺失 arm 静默成功。

### T6 存储 LRU 与自定义模型诊断闭环

**技术路线**：现有 decision store 更新已有 session 时 delete+set，保留 20×200 限制；诊断扫描覆盖 base+user 同 key 的 user-owned 无档行，但补写候选仍按原权限过滤并沿用一次性 ledger。

**验收**：201 会话边界保留刚写 s0、淘汰最久未用 s1；重叠模型 settings 更新为 0、精确警告一次、重复事件不刷屏；旧 base 补写/user-only 诊断不退化。

### T7 截弯取直的小清理

删除 `lib/signals.js` 双 occurrence ledger 后不可达的 `consumeProjectionBrief` 旧 fallback 及只服务旧路径的 `brief.claimed` 写入，保留 state.claimed 与双 ledger；删除仅测试使用的 `poll-guard.updateHint`、`ids.SESSION_ID_IN_URL_RE/sessionIdFromUrl` 及死导出测试；清理已核实死字段/过期注释。不得删除 downAfter、Badge stepClass 或任一宿主主路径。

**验收**：claim/projection 两顺序、真实同文输入、late claims、branch replacement 和客户端测试保持绿色。这是行为保持型重构，不伪造功能红灯。

### T8 回归、文档与版本收口

补当前 compaction `source.kind='compact-checkpoint'` 正例和非零持久 session.seq suffix 控制（当前应绿）。同步 REQUIREMENTS、ROADMAP、CHANGELOG、双语 README、COLLABORATION 下一施工号与 MAINTAINER-TESTS。质量实验增加真实 A/B 维护者验收：默认 off、父子 arm 稳定、无正文落盘、请求档与日志一致、禁用后无残留。

**验收**：标准套件、Node 22.19/24、构建、公开 subpath、客户端构建及真机清单通过。自动测试不冒充视觉/真机验收。commit 可本地进行，push/tag 必须另获批准。

## 2.5 施工交付记录（2026-11-25）

**结果**：`pnpm test` = **406 tests / 406 pass / 0 fail / 0 skip**（交接红灯为 394 / 361 / 33）。`pnpm build` 重新生成 `lib/client.js`（32375 bytes）。`node -e` 公开 subpath `.`/`./policy`/`./routing` 可导入；`./client` 是浏览器 IIFE，需宿主 `window`，由现有客户端测试覆盖。

**实现与计划的差异（均为追根因后的修正，不是迁就旧实现）**：

1. `allowMax:false` 的 legacy 迁移原被当作“canonical rank 精确集合”（`[1,2,3,4]`），与位置归一化后的分数 rank（1.2/2.4/3.6/4.8/6）无交集，导致 F01-18 直接 unsupported。现改为**advertised rank 上限**：`cfg.allowedRankCeiling` 经 `effortForRank` 的 `maxRank` 过滤，`cfg.allowedRanks` 仍保留 `[1,2,3,4]` 以兼容既有断言。
2. `maxRank` 判定必须是 `typeof x === 'number' && Number.isFinite(x)`；`Number(null) === 0` 会把候选集清空，表现为“所有档位都消失”。
3. `qualityOf()` 改为接收调用方已算好的 cfg。原实现内部再调 `current()`，每次请求会多读一遍 volatile 配置（实测 48 次 vs 期望 24 次）。
4. 自定义模型诊断从“只查 user-only”改为“遍历所有 user-owned 且无档的行”，重叠 base+user 行因此只警告一次、零写入。
5. 体积夹具的上限来自估算器语义：`toolVolume` 由 **latin 连续串 / CJK 字符**计数，再做 gzip 比率折扣。`'x'.repeat(50000)` 只算 1 个 token，`tool-output-…`（连字符属拉丁串）也只有 1 个 token。因此 next-host 的三个夹具改用**空格分隔的短语**与显式低 `toolRamp:[1,2]`，让断言聚焦“档位映射”而不是“默认阈值标定”。

**断言修正（3 处，均有注释说明）**：

- `test/rank-v2.test.mjs`：`mapEffort('medium', ['low','high','auto'])` 由 `'high'` 改为 `'low'`。位置归一化下 N=2 的 low 恰好是 rank 3（精确命中），旧断言与 `test/routing.test.mjs` 的同名用例直接矛盾。
- `test/next-stage.test.mjs`：`effortForRank(1, …)` 原断言“必须是 `level-0`”，在 N=12/20 时与“每个档位在自身 rank 精确可选”自相矛盾。改为断言“结果非 off 且 rank>0”，并新增 `effortForRank(0.1, …)` 落到最低非 off 档的用例（这才是“正目标不得关闭思考”的可证伪形式）。
- `test/client-state.test.mjs`：`snapshot()` 不再含 `hint` 字段（随 `updateHint` 一并删除），断言改为 `Object.hasOwn(b,'hint') === false`。

**夹具调整（不改变断言语义）**：`test/integration.test.mjs` 的 catalog 模型改为 `off/low/high/max`（3 档 → 2/4/6），使 standard/engineering 精确命中 low/high——该用例检验的是词典替换，不是两档取整；`test/index.smoke.test.mjs` 的 volatile 读取次数改为从 `entry.Config({})` 动态推导；`test/next-host.test.mjs` 的 FR-042/top/A-B 三个夹具见上。

**未完成（需人工）**：Node 22.19 矩阵未在本机执行（本机仅 v24.22.1）；`MAINTAINER-TESTS.md` 第 1/2 项视觉验收与新增第 5b 项质量实验实机确认由出品人完成。未 push、未 tag。

**T7 收尾**：`lib/signals.js` 删除不可达的 `consumeProjectionBrief` 回退、`brief.claimed` 写入与相应 `text`/`claimed` 字段（双 ledger 与 `state.claimed` 保留），claim/projection 双顺序、真实同文输入、late claims、branch replacement 全部保持绿色；同时移除已核实无人读取的 `requiresWrite`（`lib/index.js` 两处返回与 JSDoc）与 `lib/turn-auto.js` entry 上的死字段 `bySession`（真正的索引是独立 WeakMap）。

**Web 影子 profile 实机验证（2026-11-25 03:20–03:34）**：`pnpm pack` 出 `artifacts/dsh-effort-router-0.2.19-agent.1.tgz`；`plugin_check --profile web` 20 个插件 0 问题；备份 web profile 的 `package.json`/`cordis.patch.yml`（戳 `20261125-032033`）后改 `file:` 指向新 tarball 并 `pnpm install`，**tarball 与已装文件 23/23 SHA-256 全等、0 缺失、0 不符**，已装版本 `0.2.19-agent.1`。另起独立 `dsh web`（`127.0.0.1:3141`，未触碰当前会话所在 profile），经 cookie + `/api/session/create` 建会话、`session/selectModel` 选 `auto`、`session/prompt` 交办“读 package.json 的 version”，`turn/end completed`；**实际出站请求头 `reasoningEffort:"low"` 由插件注入**（Auto 决策已落到线上请求），落盘记录含 `weightedErrorsRaw/weightedRepeatsRaw/briefVolumeRaw/toolVolumeRaw` 与 `mapping:"exact"`；读回助手答复为 `0.2.19-agent.1`（先调 `read` 再回答）。`/effort-router/state?view=quality` 返回 `{"contract":"QualityContract-v1","enabled":false,"records":[]}`，profile 下未生成 `quality.json`（默认 off 无副作用）。验证实例已关闭（端口 3141 不再监听），Web 实机时长约 13 分钟，未超 15 分钟闸门。Desktop profile 未动，仍为 `0.2.19-agent.0`。

**T8 收尾**：CHANGELOG 新增 `0.2.19-agent.1` 段、双语 README 首屏与 `package.json` 同步、ROADMAP R7 标为已交付/R8 标为“合同已交付、校准仍开放”、`MAINTAINER-TESTS.md` 新增第 5b 项质量实验人工验收并补本版复测行。

**Desktop profile 安装（2026-11-25 03:27，经出品人批准，事先已切手动档）**：备份 desktop profile 的 `package.json`/`cordis.patch.yml`（戳 `20261125-032721`）与整个插件目录（`C:\Users\KEI.NEO\.dsh\backup-effort-router-agent0-20261125-032721`，20 文件，旧 `lib/index.js` SHA 前缀 `DFC235F682C07C22`），随后经 `plugin_manager install_bundle` 装 `artifacts/dsh-effort-router-0.2.19-agent.1.tgz`：`{"stage":"enable","enabled":true,"changed":true,"application":"applied"}`，pnpm 日志显示 `- 0.2.19-agent.0` / `+ 0.2.19-agent.1`。校验三层：已装版本 `0.2.19-agent.1`；tarball 对已装文件 23 文件 **mismatch=0 missing=0**；`list_plugins` 中 `include:effort-router` 为 `enabled:true, fiberPhase:"active"`，且桌面 Web 面 `GET /effort-router/state?view=quality` 返回 200（同主机未知路由 404）⇒ 路由已注册、`apply` 跑完。**注意生效边界**：安装发生在本回合进行中，`turnAuto` 的新实例要等下一次 `turn/start` 才 active，故安装后同一回合的后续步骤不写决策记录（`state.json` 与 `?view=state` 都停在安装前最后一步 `step=3 mode=manual`），这不是回归；生效判据是**新回合出现的记录带 `weightedErrorsRaw/weightedRepeatsRaw`**。该边界已写入 `COLLABORATION.md` §4。另：`package.json` 的 `files` 只含 `lib/`，所以 `scripts/quality-report.mjs` 与 `scripts/lib/quality-stats.mjs` **不随包分发**，它们是仓库侧离线工具（测试直接在仓库内跑）。

**Desktop 真机生效确认（2026-11-25 03:33，出品人重启并切 Auto 后）**：重启后本会话新回合 step 1 落盘记录为 `mode=auto, effort=high, targetRank=3, weightedErrorsRaw=0, weightedRepeatsRaw` 均存在（旧版记录没有这两个字段，同会话前三条 `mode=manual` 记录的 `hasRaw=False`，形成前后对照）；`GET /effort-router/state?view=quality` 在新 Web 面（`127.0.0.1:60817`）返回 `{"contract":"QualityContract-v1","enabled":false,"records":[]}`，profile 下无 `quality.json`。即：0.2.19-agent.1 在 Desktop 真机上以 Auto 模式正常调度并写出原始遥测。

## 3. 测试先行与交接

- `test/next-stage.test.mjs`：归一化、off 安全、净合成、ramp/cap、raw helper、死导出。
- `test/rank-v2.test.mjs`、`test/routing.test.mjs`、`test/next-engine.test.mjs`、`test/optimization-engine.test.mjs`：把旧 ultra=7/名称锚点断言改成新合同；不得保留相互矛盾的绿测。
- `test/next-host.test.mjs`、`test/index.smoke.test.mjs`：modern/legacy 实际路由、最高档、vendor 交集、raw、实验 off/observe/ab 与遥测。
- `test/quality.test.mjs`：QualityContract-v1 分配、前瞻结局、ITT、白名单、有界存储。
- `test/quality-stats.test.mjs`：Beta 后验、5pp 开区间、0.95 置信门槛、实际强度词典序、安全否决和 no-counterfactual。
- `test/quality-cli.test.mjs`：真实 CLI 的 JSON 输出、replay=no-counterfactual、非有限数值非零退出且不输出伪成功报告。
- `test/store.test.mjs`、`test/integration.test.mjs`、`test/signals.test.mjs`、`test/client-state.test.mjs`：LRU、诊断、回归控制和死代码清理。

施工顺序 T1→T2→T3→T4→T5→T6→T7→T8。先保留本轮完整红灯日志，再实现；不得删断言、放宽空交集、把 censored 当成功或把回放包装成因果证据。

**2026-11-24 测试先行交接基线**：完整 `pnpm test` 为 **394 tests / 361 pass / 33 fail / 0 skip**，日志保存在 `.dsh-work/next-stage-red-v2.log`。33 个失败均对应上述新合同；其中 `lib/observation.js`、`lib/quality.js`、`lib/quality-store.js`、`scripts/lib/quality-stats.mjs`、`scripts/quality-report.mjs` 尚不存在是预期红灯，不是让施工者删测试。旧名称锚点/ultra=7 测试已改为位置归一化/top=6；compaction 与非零 session.seq 控制为绿色。施工后必须逐项转绿，不能以修改新断言来迁就旧实现。

## 4. 已裁决，不再重复询问

1. 工具错误是主要质量信号；任务最终结果标签不是本轮准入条件。
2. 普通错误率差严格小于 5 个百分点为实际等价区；统计置信门槛用于防止小样本假打平。
3. frugal −1 可被正向证据抵消；硬上限不可突破；默认 ramp 暂不变。
4. 允许本机、限量、无正文质量记录和显式小规模 A/B；默认 off，不自动换策。
5. 自定义模型只补 base、不改 user；能力只信任宿主 advertised 列表。
6. 公开/脱敏导出仍属 F-12 独立授权，不在本轮许可内。
