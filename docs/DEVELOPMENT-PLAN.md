# dsh-effort-router 下一阶段开发计划

> 本文件是当前施工计划；历史批次以 CHANGELOG、ROADMAP 和 git tag 为准。
>
> 当前基线：`0119083` / `0.2.19-agent.1`，原始完整测试 **406/406 通过**。下一施工版本为 **`0.2.19-agent.2`**。本计划不授权 push 或 tag。
>
> 2026-11-25 第二轮审查：T1–T8 已交付，但质量前瞻结局、分层分析、信号归属和若干生命周期边界仍未闭合。当前施工任务为下文 **T9–T18**；T1–T8 及其交付记录保留为历史，不得重复施工。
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

## 2.6 当前施工任务（T9–T20，2026-12-01 第二轮审查与 rc.5 对齐）

### 审查结论：截弯取直发生在根因层，不做风格性重写

- **最高优先级不是调参，而是补齐证据链。** 生产质量记录在决策时以 `batches: []` 立即写入，后续没有 finalize/upsert，因而恒为 censored；离线比较又允许非等价 candidate 以 lower-error 胜出。真实 A/B 和自动调 ramp 必须继续暂停。
- `subagentReturn` 在事件生成端没有按实际 call 结果归属，也没有在写入时执行配置门控；同代 projection shrink 会把同批追加的新后缀当成已消费。两者会造成错误证据或永久漏证据，应先于性能美化修复。
- live 空 anchors、turn-auto 强引用注册表、无界 custom-model sync、客户端隐藏页扫描和可空 AbortController 所有权均有可复现根因；只做局部修复。signals 增量扫描、gzip、modern/legacy 双路径、wrapper 所有权、客户端 fail-closed 身份和按需负载均保留。
- 不重写 `ERROR_TEXT` 兼容导出，不恢复 URL/merged anchors，不清理有意保留的 skin hook，不为“优雅”合并 modern/legacy。F-09 同步 gzip、F-11 重启旧错误、F-12 公开导出继续延期；默认 ramp、frugal=-1、maxEscalations 和词典不变。

### T9 信号归属、投影游标与统一保留生命周期

**技术路线**：在 `lib/signals.js` 保留内部工具 callId，并把 result 的 callId/source.callId 关联到实际 subagent 调用；事件写入时检查配置，legacy 混合并行且无法归属时保守不发，单子代理兼容正例保留。把消息游标从单纯数组长度升级为可识别物理 occurrence 的稳定事实，shrink 时保留旧证据，只消费确认未处理的新后缀；把 claim/occurrence prune 移到统一 collect/turn 生命周期，而不是只在 onClaimed 末尾执行。

**验收**：关闭期结果重开后不补放；并行 sibling read 不算 subagent return，匹配 callId 的真实返回才计；同代 shrink+追加的新 user/tool 只计一次且旧证据不重复；projection-only 20 turns 后按现有 `turn−4` 窗口保留，窗口内 late claim 不多计。纯 shrink、replaceGeneration 和现有同文 occurrence 测试保持绿色。

### T10 净合成后再执行 trivial lift cap

**技术路线**：只调整 `lib/policy.js decideEffort()` 的合成顺序，把 `origin + error + volume − frugal` 先形成净 lift，再执行 trivialLiftCap、route ceiling、allow-list 和 warm-up。不得改默认阈值或把 trivial cap 变成对全部负向证据的钳制。

**验收**：trivial 起点 2、正 lift 2、frugal 1 得 target=3；无 frugal 时 trivial cap 仍为 +1；route ceiling、warm-up 和既有净强度测试全部保持。

### T11 接通真实前瞻质量结局

**技术路线**：抽共享的 content-free per-session observation tracker，在公开 `session/event` 与 step/turn 边界收集分配后的新工具结果并终结 H 窗；modern/legacy 共用，不在两条路径分别补丁。采用已裁决方案 B：下界为 `step >= decisionStep && eventSeq > decisionEventSeq`，同一步但发生在决策之后的结果也进入结局；上界仍为 `step <= decisionStep + horizonSteps`，不延长 H。决策时建立 open assignment，窗口关闭时 upsert 最终 clean/error/censored；保留 eventSeq、generation 和幂等键，重复事件不重复 assignment，替换分支按现有 fail-closed 规则处理。

**验收**：同一步 post-decision 与 H1/H2 后续新错误都进入原 arm 的结局；同一步 pre-decision、其他旧事件和 H 外错误不计；无工具在关窗后才 censored；并行结果、重复 step/turn、跨 turn 同 step 不重复计数；arm 内后续改档仍按 ITT 记录。方案 B 不改变在线时序，step N 工具结果仍必须在 step N+1 请求前进入 signals/error lift。运行时只保存结构化元数据，不保存正文。

### T12 质量记录身份、配置边界与原子存储

**技术路线**：记录增加配置版本/哈希和足够的 turn/eventSeq/generation 身份；`quality-store` 支持按唯一 id upsert，flush 复用 `lib/store.js` 的 tmp+rename 原子写范式。实际 store 使用实时 `qualityRecordLimit`（默认 2000）和 `qualityRetentionDays`（默认 14），off 不创建、不改写旧文件；baseline 携带任何 ramp/maxEscalations override 直接拒绝。

**验收**：跨 turn 同 step id 不碰撞；三次决策在 limit=2 时落盘仅两条，TTL flush 后真实清理；off 的既有文件字节不变；损坏文件安全降级；重启/重复终结不重复 assignment；baseline 永远等于未修改生产策略。

### T13 离线比较器、实验隔离与预注册分层

**技术路线**：修复 `compareQualityArms` 词典序，非等价一律保持 baseline；replay、shadow 和零 finalized trials 都输出 `no-counterfactual`。严格校验 status、counters 和全部有限数值，severe/hard 只计一次；CLI 支持 `--candidate-arm`、`--experiment-id`，多实验未指定时失败，未知 source/contract 失败。新增 `compareQualityStrata`，按 modelHash/origin/subagent/budgetBand 分层独立比较，再用显式 `--weights` 汇总错误率、实际强度和暴露量，不把加权率伪造成 Beta 计数。

**验收**：candidate 错误更少但未过等价门仍不毕业；任意 tool16k arm 可报告；多实验不混池；安全 veto 独立生效；分层权重缺失、非正、非有限或总和不为 1 时失败；任一层 inconclusive/unsafe 时总体保持 baseline。同 ordinal rank 不跨模型视为同成本。

### T14 live anchors 与自定义模型同步/诊断

**技术路线**：指定 live session 且投影可用时，空 `{}` 也是权威快照，不再回退 stored 全历史；非 live 才读 stored。rc.5 读取统一走 T20 的 scoped snapshot/handle 适配层。custom model sync 改 running+dirty 合并，突发最多当前轮和最终一轮；user-owned resolver 返回 null 表示未知，不告警也不记 confirmed hole，只有明确 `efforts:[]` 精确告警一次。

**验收**：连续三次 live 空轮询 stored 读取为 0；20 次慢 resolver 突发 describe 调用为启动 1+合并 1；null 零告警，explicit-empty 恰好一次；已有 base/user 权限边界和持久 records 投影不变。

### T15 turn-auto 注册表允许 agent 回收

**技术路线**：用 WeakRef entry 和定期清理替代 `installed=[]` 对 agent/session 的强持有，保留 records/bySession WeakMap。dispose 仍恢复所有存活且仍由插件拥有的 wrapper，第三方外层 wrapper 不覆盖；不得用 LRU 误丢存活恢复义务。

**验收**：`node --expose-gc` 独立探针中已注册 agent 可回收、强引用控制不可回收；dispose 恢复 exact native current，third-party wrapper 保持；turn/step 路径行为不变。

### T16 客户端后台休眠、 trailing 合并与请求所有权

**技术路线**：`src/client/trajectory.ts` 把 visibility 判断前移到 wake/register/switch 入口，hidden 只标 dirty，visible 后每 root 合并恢复一次。普通新增行走 trailing/dirty，不取消已有 2.5 秒 timer；避免调度路径反复全量 rowsOf，保留首次绘制和第八次 full sweep 兜底。请求完成所有权使用 loadId/独立 token，不能比较可空 controller；Badge hidden 清理空醒 timer，visible 立即刷新。

**验收**：hidden 新 root/row/session switch 零 row scan、零 fetch、零新 timer；visible 合并恢复；流式新增行请求频率有上限且无并发；无 AbortController 且新旧请求逆序完成时旧 finally 不影响新 single-flight，只有最新代次能绘制。现有身份、HMR dispose 和 caption 清理顺序不变。

### T17 打包门禁由声明与依赖图驱动

**技术路线**：新增仓库侧 `scripts/lib/pack-contract.mjs` 和 `scripts/check-pack.mjs`，从 package exports、files[] 及 host 相对 import/export/dynamic-import 传递图生成必检清单，再与真实 tar listing 比较。CI 调用该脚本并输出实际检查数，删除固定八项白名单；离线 scripts 仍不随包分发。

**验收**：当前 `./policy`、`./routing` 和全部运行时依赖必检；夹具漏 public/transitive/doc 文件时明确失败；当前真实 tarball 全量通过，构建产物 diff 闸门保留。

### T18 文档、版本与验证收口

**技术路线**：同步 REQUIREMENTS、ROADMAP、CHANGELOG、双语 README、COLLABORATION 和 MAINTAINER-TESTS；ROADMAP R8 改成“分配外壳已交付，前瞻结局/分层比较未闭合”，不能直接进入真实 A/B。下一施工号为 `0.2.19-agent.2`，不升基三位。

**验收**：标准测试、客户端构建及 diff、真实 pack 合同、公开 subpath、Node 22.19/24 矩阵通过；DSH rc.5 的宿主验证环境明确为 Node 24.9+。随后按验证阶梯做 Web 安装和成熟项目 15 分钟内实机验证。自动测试不冒充视觉/真机验收；commit 可本地，push/tag 必须另获出品人批准。

### T19 Badge 跟随权威原生选择并及时反映新决策

**技术路线**：区分“等待首次决策的原生选择”和“已经发生的实际决策”。state 路由增加 `selection:{mode,effort}|null`，宿主只组合 live Agent 的原始选择、`modelSelection.pending/lastUsed` 与 `agentDefaultModel.currentSelection()` 等公开只读证据，不把 pending 当作选择来源证明；已有 `last` 永远优先并继续展示实际 effort。客户端用 `ctx.remote.session.observeProjections()` 感知原生选择变化，用 `observeEvent()` 过滤 `request/header`，在事件到达、agent/request 已记录决策后立即刷新；2.5 秒轮询只作断流兜底。订阅与请求绑定组件 AbortController，保留会话归属、防晚响应、hidden 休眠和单 flight。不得恢复被否决的 isSelectionEcho。

**验收**：新会话无任何决策时，原生 Auto 显示 Auto，切换具体档立即对应切换；第一条 effort-router 决策出现后及时换成实际档与理由；last=null 且原生具体档时不得误显示 Auto，原生状态不可证时显示中性 Unknown；manual 与 manual-stripped 仍有明确区分；跨会话、隐藏页恢复和失败刷新不串用旧选择。若实机仍出现前两次“手动”，抓首次/第二次 pending、lastUsed、raw current 和 store.last 后再定位，不按症状改 modern echo 判定。

### T20 DSH 0.2.2-rc.5 公共 API 适配与实机兼容

**技术路线**：新增集中的 projection 读取适配层，rc.5 使用 `snapshot(session, keys)` 和 `await register()` 返回的 ProjectionHandle，保存 ready/handle 供 anchors 与 signals 使用；旧运行时能力集中在同一适配层，不在 signals、anchors、路由分别堆条件补丁。anchors 移除 registry `stateOf/cachedSnapshot` 依赖，signals 的 contextPressure/tokenUsage/todos 改 scoped snapshot，保留空值与不可用区别。rc.5 `snapshot()` 已实证为完全同步且返回 `{asOfSeq,values}`，因此 `createSignals().collect()` 保持同步，不把 async 扩散到 modern/legacy 决策链。继续只使用 public `session/event`、modern agent 缝和公开 SessionHeader 血缘；不为 legacy 虚构 rc.5 事件。完成迁移和回归后才把 `0.2.2-rc.5` 加入 `lib/runtime.js` 白名单，不能只追加版本字符串。peer 范围暂不扩大。DSH rc.5 自身要求 Node `>=24.9.0`，rc.5 实机/CI 必须满足；插件 engines 不机械跟随宿主抬高，保留 Node 22.19/24 矩阵验证旧宿主与纯实现，除非施工实际引入新的运行时要求。

**验收**：rc.5 夹具中异步 register 完成后才发布读取，anchors/signals 不再调用旧 registry 方法；既有 modern 路由、off 旁路、manual 保留、raw 遥测与 anchors 保持；旧 API 对照夹具仍通过。构建后在 Desktop 与 Web 的 0.2.2-rc.5 各做安装、加载、Auto/具体档切换、两步工具会话、历史 anchors、Badge 首决策与禁用/卸载恢复验证；自动测试和实机结果分别记录。

### 本轮裁决

1. **同一步工具结果进入 H 窗（已裁决方案 B）**：把 eventSeq 严格晚于 decisionEventSeq 的同一步结果纳入，因为它们发生在决策之后；同一步之前的结果仍排除，H 上界保持 decisionStep+horizonSteps 不变。**方案 B 只改变离线质量结局归因，不改变在线路由时序**：DSH 在 step/end 前已提交本步工具结果，下一次 model.current/agent/pre-step 必须立即扫描这些结果并把 error lift 用于 step N+1 请求，严禁延至 N+2；现有 modern 连续请求与 parallel-results 绿色控制继续锁定该行为。
2. **严重失败/硬约束（已裁决）**：只使用结构化工具/宿主事实，不发明正文关键词 heuristic；现有事件不足时先定义宿主事实缝，再实现 veto 输入。
3. **后代代理 arm 继承（技术路线已收敛）**：arm 是一次实验分配，不是 DSH 原生代理层级。优先沿公开 parentSession 血缘继承最近的已知根任务 assignment；血缘或 assignment 不可证时保持 baseline，不独立抽签，也不要求宿主新增“孙代理”API。
4. **禁用后的档位与显示（已裁决）**：完全禁用/卸载后 Auto 列表、人工具体档和徽标均交原生 DSH；Config `enabled=false` 也不改写或剥离用户原生选择，不另造一套禁用 UI。
5. **首次决策前 Badge（已形成 T19）**：无决策时跟随权威原生 Auto/具体档选择；有实际决策后及时显示实际档。旧代码 `last=null` 默认 Auto，而“手动”只能来自已有 last 或运行包漂移，需在实机验证中区分这两种情况。
6. **真实前瞻 A/B（已裁决）**：暂不开启；仅在 T11–T13 全部通过、样本量/置信规则预注册并另获小规模本地 A/B 授权时手动 opt-in，不自动调参，不进入 F-12。

## 3. 测试先行与交接

- `test/next-signals-lifecycle.test.mjs`：T9 的配置门控、callId 归属、shrink+append 游标和 projection-only retention。
- `test/next-stage.test.mjs`：T10 的 trivial cap 净合成顺序；其余原归一化/raw 测试为绿色控制。
- `test/next-quality-lifecycle.test.mjs`、`test/next-quality-store.test.mjs`：T11/T12 的真实 modern/legacy 结局、幂等身份、limit/TTL/off 和原子存储。
- `test/quality.test.mjs`：baseline 不得携带 override；方案 B 的同一步 post/pre-decision 边界、重复事件和 H 上界。
- `test/quality-stats.test.mjs`、`test/next-quality-strata.test.mjs`、`test/quality-cli.test.mjs`：T13 的词典序、严格 schema、no-counterfactual、任意 arm、实验隔离与预注册分层。
- `test/next-host-lifecycle.test.mjs`、`test/next-turn-auto-gc.test.mjs`、`test/helpers/turn-auto-gc.fixture.mjs`：T14/T15 的 anchors、sync/diagnostic 和 WeakRef/restore。
- `test/next-client-lifecycle.test.mjs`：T16 的 hidden、trailing、request token 和 Badge 生命周期。
- `test/next-pack-contract.test.mjs`、`test/ci-pack-contract.test.mjs`：T17 的真实打包声明/依赖图合同。
- `test/version-policy.test.mjs`：T18 的 agent.2 与 REQUIREMENTS 基线防漂移。
- `test/next-badge-selection.test.mjs`：T19 的原生选择、Unknown、last 优先、相等判断与事件驱动刷新。
- `test/next-rc5-contract.test.mjs`：T20 的 ProjectionHandle/scoped snapshot、signals 三键读取、modern/off/manual 与 rc.5 公共缝。

施工顺序建议 **T9→T10→T20→T11/T12→T13→T14/T15→T16/T19→T17→T18**。先保留本轮完整红灯日志，再实现；不得删断言、放宽空交集、把 censored 当成功、把 replay/shadow 包装成因果证据，或为迁就旧实现改回非等价 candidate 毕业。缺失的新导出/脚本属于预期红灯。

**2026-12-01 方案 B 测试先行交接基线**：原始代码为 406/406；加入 T9–T20 全部测试后，完整 `pnpm test` 实测 **460 tests / 410 pass / 50 fail / 0 skip**，日志为 `.dsh-work/next-stage-red-v5-plan-b.log`。50 个失败均对应新合同：T9–T18 共 38 个，T19 Badge 共 7 个，T20 rc.5 共 5 个。方案 B 新增 3 个有效红灯：纯 classifier 的同一步 post-decision 错误当前为 2 calls/1 error、合同要求 3/2；modern 与 legacy 的同一步工具错误当前都为 censored、合同要求 error。`scripts/lib/pack-contract.mjs` 尚不存在、`compareQualityStrata` 尚未导出、rc.5 尚未加入运行时白名单都是预期红灯。off 不改文件、H 外错误不重开、dispose wrapper 所有权、连续两次 raw Auto 不显示手动、depth-2 血缘等正向控制保持绿色。H 窗集成测试同时覆盖**同一步 post-decision 与后续 step**，并保留 pre-decision/H 外排除控制。本轮只改测试与计划，未改业务实现。

## 3.1 施工交付记录（2026-12-01，T9–T20 完成）

**结果**：`node --test "test/**/*.test.mjs"` = **463 tests / 463 pass / 0 fail / 0 skip**。`pnpm build` 重新生成 `lib/client.js`（36404 bytes）。50 个交接红灯全部转绿，且未修改任何既有绿测的断言语义（只按方案 B 调整了 3 个合同本身的期望）。

**逐项落点**：
- T9 `lib/signals.js`：报错事件在写入时按配置门控；`subagentReturn` 改按实际 `callId` 归属（无 `callId` 的旧投影仅在单次调用时无歧义接受）；同代 shrink 用 head/tail 签名 `resyncStart` 重定位而不是丢弃同批证据；`collect()` 每步 `prune()`，projection-only 会话不再无界增长。
- T10 `lib/policy.js`：`decideEffort` 先合成净 lift（含 frugal 扣减）再执行 trivial cap，`targetRank` 由净合成决定。
- T11/T12 `lib/quality-tracker.js`（新增）、`lib/quality.js`、`lib/quality-store.js`：决策开窗、H 内（含同一步 post-decision）工具结果原地 `upsert` 终结，H 外不得重开；记录携带 `configVersion` 与含 `eventSeq` 的身份；store 支持 `limit`/`retentionDays` 实时函数、off 不建文件、`tmp`+`rename` 原子写、失败保留旧文件并只告警一次。
- T13 `scripts/lib/quality-stats.mjs`、`scripts/quality-report.mjs`：证据来源白名单（`prospective|replay|shadow`），非因果来源一律 `no-counterfactual`；等价性是**门槛**（只有等价成立才允许「更低强度」毕业）；严重度只计一次；新增 `compareQualityStrata` 预注册分层与 `--candidate-arm/--experiment-id/--strata/--weights`。
- T14 `lib/index.js`：`anchors` 改走保留的 `ProjectionHandle`/`snapshot` 适配层，live 空表权威、不可读才回落 stored；custom model 同步合并为单飞+尾随一次；诊断区分「宿主无法回答」与「宿主回答为零档位」。
- T15 `lib/turn-auto.js`：注册表存 `WeakRef`，dispose 仍只恢复自己安装的 wrapper。
- T16 `src/client/trajectory.ts`、`src/client/Badge.tsx`：hidden 不排 timer、不扫行、不发请求；流式新增行走 2.5s 尾随；请求所有权改用 `loadId` 令牌（无 `AbortController` 时旧 `finally` 不再误放行）；被 prune 的行重新插入时立即补读。
- T17 `scripts/lib/pack-contract.mjs`、`scripts/check-pack.mjs`（新增）+ CI：由 `exports` 声明与静态/动态 import 传递图推导必需条目，`npm pack` 实测 25 条目全含。
- T18 版本/文档：`0.2.19-agent.2`，README/COLLABORATION/CHANGELOG/REQUIREMENTS 同步，`version-policy` 增加 REQUIREMENTS 基线防漂移。
- T19 `src/client/{Badge.tsx,index.tsx,badge-state.js,locales.ts}`、`lib/index.js`：路由新增 `selection`（原生 `agents.get(sessionId).model.current()` 优先，projection `modelSelection` 兜底）；Badge 按「决策 → 原生选择 → `Unknown`」渲染，`selection` 参与相等判断，`observeProjections`/`observeEvent(request/header)` 驱动即时刷新并 abort 旧读，缺失流 API 时退化轮询。
- T20 `lib/projection-face.js`（新增）、`lib/runtime.js`、`lib/index.js`：rc.5 进入白名单；投影读取集中到一个面（`snapshot(session, keys)` 同步返回 `{asOfSeq, values}`，回退 `stateOf`/`cachedSnapshot`/handle）；disabled 时完全交原生，不再剥离不受支持的 manual。

**与测试或夹具相关的三处说明（均为保真修正，非放宽断言）**：
1. `test/helpers/host-0.2.2-harness.mjs` 增补 `agents` 服务（`get(id)`/`list()`），依据真实包内 `super(ctx, "agents")` 与 `get(id)`；这是 T19「无决策时读原生选择」唯一的真实缝，属夹具对宿主服务面的补齐。
2. `test/next-rc5-contract.test.mjs` 的 tokenUsage 夹具由 `{used, limit}` 改为真实 `dsh-token-meter` 的 `{totals: {uncachedInputTokens, outputTokens}}`（`sessionTokens` 期望值 10 不变）。
3. 用户自有 custom model 的诊断语义定为三态：`resolveModelInfo` 返回 `null`＝宿主无法回答（静默、下轮重问）；返回记录但无 `reasoning` 表或 `efforts: []`＝确认零档位（一次性告警）；有档位则正常填充。`integration.test.mjs` 的两条既有断言即此语义。

**安装与启用状态（2026-12-01 07:00 更新）**：两个 profile 都已安装 `0.2.19-agent.2` 并解除停用，逐文件哈希与仓库一致。
- `web`：`cordis.patch.yml` 的用户行改为注释、auto-upgrade 托管块内 `disabled: true` → `false`；已重启该宿主并用 Web RPC 闭环自证（见下）。
- `desktop`：`cordis.patch.yml:366-369` 的 `- id: effort-router / disabled: true` 改为注释（无 auto-upgrade 托管块），`pnpm add file:…agent.2.tgz` 完成；**宿主仍是旧进程，需重启 Desktop 应用后生效**。
- 根因说明：`Auto` 不是宿主原生档，而是本插件在 `lib/capability.js` 里通过 `advertiseAutoMask` 给每个 adapter 的 `resolveModel` 追加的虚拟档；插件被停用后选择器只剩原生/填充档（`off/low/high/max`）。因此"选择器没有 Auto"＝插件未加载，不是调度缺陷。

**Web 实机闭环证据（2026-12-01，`dsh web` 独立实例 :3080，DSH 0.2.2-rc.5）**：
- 启用前后同一 RPC `session/modelCatalog` 对比：改前 13 个模型全部无 `auto`；改后每个有思考档的模型末尾都带 `auto`（例如 `deepseek-account/deepseek-flash: off,low,high,max,auto`、`qwen-token-plan-cn/deepseek-v4.1-flash: low,high,max,auto`）。这是选择器渲染的数据源。
- 新建会话选 `auto` 后发一轮 prompt，落盘决策为 `mode:"auto", effort:"low", tier:"low", targetRank:2, warmup:true, projectionsAvailable:true`——Auto 贯穿到调度层。
- 对照：同一会话选具体档 `high` 后发一轮，落盘为 `mode:"manual", effort:"high", tier:null, stepClass:null`——手动档不被改写、不被调度。
- 该实例 stderr 全程为空，无 `unsupported DSH runtime`。

**尚未完成、需要出品人参与的验收项**：
- 重启 Desktop 应用后复验：选择器出现 `Auto`、徽标显示原生档位而非伪造 Auto、轨迹 chip 正常、日志无 `unsupported DSH runtime`。
- 客户端 `observeProjections`/`observeEvent` 的真实签名在本机安装的 dsh 包中无法证实（安装的 session-controller 版本无此 API）。实现按测试契约做 typeof 守卫、缺失即退化 2.5s 轮询；rc.5 实机若签名不同，仅需调整 `src/client/Badge.tsx` 的 `StreamSource` 适配。
- 真实前瞻 A/B 与自动调 ramp 仍按裁决保持关闭，未采集任何生产样本。

## 4. 已裁决，不再重复询问

1. 工具错误是主要质量信号；任务最终结果标签不是本轮准入条件。
2. 普通错误率差严格小于 5 个百分点为实际等价区；统计置信门槛用于防止小样本假打平。
3. frugal −1 可被正向证据抵消；硬上限不可突破；默认 ramp 暂不变。
4. 允许本机、限量、无正文质量记录和显式小规模 A/B；默认 off，不自动换策。
5. 自定义模型只补 base、不改 user；能力只信任宿主 advertised 列表。
6. 公开/脱敏导出仍属 F-12 独立授权，不在本轮许可内。
