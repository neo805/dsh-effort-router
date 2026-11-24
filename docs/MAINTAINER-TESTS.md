# 维护者实机验收备忘录 / Maintainer's on-device test memo

> **用途。** 本文件记录**只有维护者**（在真实客户端里）才能确认的检查项。
> 自动化测试覆盖不到的宿主缝、渲染与跨宿主行为都登记在这里；
> **AI 协作者不重复申请这类复测**，维护者在**大版本号升级时**（如 0.2 → 0.3）
> 或在涉及 UI 宿主缝的改动后，挑一次集中确认即可。
>
> **English abstract.** A running list of acceptance checks that only the human
> maintainer can perform in a real client (host seams, client rendering,
> cross-host behaviour). Automated tests cannot reach these; they are re-checked
> once per MAJOR version bump, not per release. Every item states how to enable
> it, what to expect, how to judge a failure, and how to roll back.

---

## 0. 通用约定

- **改配置**：本插件**没有设置界面**，所有开关都在 profile 侧的插件配置里
  （`$DSH_HOME/profiles/<profile>/…` 的插件配置行，或直接让 Agent 代改）。
  改完需要**刷新页面**才生效（客户端只在加载时读一次开关）。
- **回滚**：把配置改回原值即可；插件本身不含数据迁移，回退版本不会损坏状态
  （决策日志在 profile 目录下，格式向后兼容）。
- 判定原则：**渲染类问题先怀疑宿主缝，不要先当插件 bug**。宿主升级可能改动
  插槽名、props 形状或 DOM 锚点，这三者的核对结论都写在下面对应条目的
  「静态核对」里，出问题时可据此快速区分责任方。
- **不要在活动 Auto 会话期间 disable/remove 插件。** `Auto` 是插件注入的虚拟
  档位；rc.4 会在卸载时恢复 adapter 包装，但无法改写已经持久化的 Auto 选择。
  重挂载间隙里的请求仍可能被宿主以 `UNSUPPORTED_REASONING_EFFORT` 拒绝。
  临时停用请优先把 `enabled` 设为 `false`（拦截器仍在，会剥离 auto）；必须
  重挂载时，先让会话切到具体档位。
- **开发树的宿主 peer 与测试无关。** `pnpm install` 可能把 7 个 `@deepseek-ai/dsh-*`
  可选 peer（例如 `dsh-app-boot@0.2.0-rc.2`）链接进 `node_modules`；这些不是被验证
  支持的宿主版本，插件在真实加载时会**拒绝**它们，而不是猜契约。测试用
  `test/helpers/host-module-guard.mjs` 固定“宿主模块不存在”的环境，契约测试
  （`loadApplyForRuntime` / `loadRuntimeWithAppBoot`）自己注册 mock；因此装没装
  peer、装成哪个版本，都不应改变测试结果。标准命令仍是
  `node --test "test/**/*.test.mjs"`。

## 1. 轨迹视图胶囊（`trajectoryAnnotate`，默认开）

- **怎么开**：默认即开，无需操作。打开任意会话的**原生轨迹（轨迹）标签页**。
- **预期**：每个请求的边界行下方/旁边出现 `#N · provider/model · effort`
  小胶囊（等宽 9px，透明底，压在请求圆点右侧）；点击胶囊会打开原生「请求 #N」
  摘要。
- **历史会话**：服务端在会话非 live 时改读持久化日志（`sessionQuery`
  的公开读接口），因此**Desktop 与 Web 双向**都应能看到对方打开的会话胶囊。
- **静态核对（2026-10-18，宿主 0.2.1-rc.2）**：`data-trajectory-row-key`（1 处）、
  `data-request-run-index`（1 处）、`--request-boundary-offset`（2 处）均在
  `dsh-client-ui-trajectory` 里存在，DOM 锚点未变。
- **已知实测**：0.2.14 起双向跨宿主读取已实测通过（Web 读 Desktop 持有的会话
  返回 `resolved=stored`，锚点 3 个；反向在 0.2.14 交付时于 Desktop 实测通过）。
- **失败判定**：胶囊完全不出 + 路由返回 `anchorsError` 非空 → 按该字段的文本
  定位（服务缺失 / 会话日志读不到 / 日志为空）；胶囊出现但**串会话** → 属于
  0.2.11 已修的归属问题，记录现象与两个会话 id 反馈。

## 2. 对话流小注（`chatAnnotate`，**默认关**，仅大版本升级时复测一次）

- **怎么开**：把插件配置的 `chatAnnotate` 设为 `true`，刷新页面。
- **预期**：对话视图里，每个**工具调用**下方多一行灰色的
  `provider/model · 档位` 小注；没有工具调用的回合不变；关掉开关并刷新后消失。
- **历史结论**：约 0.2.7 时测过一次，**没有渲染出任何行**；此后一直默认关，
  未再复测。
- **静态核对（2026-10-18，宿主 0.2.1-rc.2）**：`conversation.chat.node`
  插槽在 `dsh-client-ui-chat/lib/client.js` 中命中 **61 处**，宿主自身的节点视图
  用的正是本插件相同的注册形状（`slots.inject` + `slots.register({ name, key,
  locale })`），`useProjection` 亦为 `ChatView` 的 props。**结论：这条缝在当前
  宿主上存在，值得一次性复测**，而非继续当作坏缝。
- **失败判定**：开启后刷新，工具调用下方仍无任何一行 → 记为宿主缝问题（不是
  插件 bug），把宿主版本号记在本文件第 5 节，并保持 `chatAnnotate: false`
  直到有结论。
- **注意**：该开关只在**页面加载时**读取一次，改完必须刷新，不要用热更新判断。

## 3. Auto 档与「手动优先」（每次大版本升级顺带确认）

- **怎么开**：默认即用。打开原生模型选择器（对话输入框右侧）。
- **预期**：
  1. 支持思考的模型，档位列表里**多出一个 `Auto`**（宿主原生列表，不是插件自绘）；
  2. 选 `Auto` → 输入框左侧徽标显示 `Auto · <具体档>`，悬停能看到分类与理由；
  3. 选某个具体档位 → 请求**原样直通**，徽标显示 `手动 · <档>`；调度器不再介入；
  4. 不支持思考的模型 → 选择器不出现档位，且请求里不会带 `reasoningEffort`
     （否则宿主会报 `UNSUPPORTED_REASONING_EFFORT`）。
- **失败判定**：`Auto` 不出现 → 可能是另一个同时注入档位的插件（例如
  `dsh-thinking-levels`）在抢同一插槽，先确认 profile 里没有并存的同类插件。

## 4. 子代理与会话状态（低频，可选）

- 起一个子代理，确认父会话的调度不被影响、子代理能正常返回。
- **0.2.15-rc.2 起，子代理按父会话的选择分流**（ROADMAP R5）：
  - 父会话跑 **Auto** → 子代理按**自己的始发简报**调度（始发分类 + 暖启动地板 +
    节俭降档），不再继承父级的具体档位；
  - 父会话选了**具体档位** → 子代理**原样继承**该档，不重新调度。
- **怎么验**：把模型选择器切到某个具体档位（如 `max`），在该会话里起一个子代理，
  然后在轨迹视图里看子代理那几步的档位应保持 `max`；再把选择器切回 `Auto` 起一个
  子代理，子代理的档位应由它自己的任务决定（可能与父会话不同）。
- **AI 已实测（两半都做了）**：0.2.15-rc.2，在 **Web 宿主**上用 session-controller
  RPC 建会话（`session/create` + `session/selectModel` + `session/prompt`）：
  - 父会话钉 `max`（manual）→ 子代理 `manual/max`，原样继承；
  - 父会话选 Auto → 子代理 `auto/high`，理由含 "subagent inherited the parent's
    scheduled level; scheduled from its own brief"。
  更早一次在 Desktop 宿主（0.2.15-rc.1，会话 `b653563f`）同样走通了 Auto 那一半。
  这条**不再需要你在 GUI 里点**，除非想复验 UI 路径本身。
- **失败判定**：父会话手动选 `max` 后，子代理那几步出现 `low/high` 等被改写的档位
  → 视为回归，记下两个会话 id 反馈。

## 5. 0.2.2 宿主：整轮 Auto 与失败关闭（0.2.17 起）

- **怎么开**：在 DSH 0.2.2 宿主（`0.2.2-alpha.2` / `0.2.2-rc.3`）上把模型选择器切成
  `Auto`，正常发一个多步任务即可。
- **预期**：逻辑上整轮保持 `Auto`；宿主在每一步捕获到的是本步调度出的具体档位
  （请求头与徽标显示 `Auto · high` 这类实际档位），原生选择器始终停留在 `Auto`
  ——调度 Auto 不会在轮末被插件写回。中途手动选具体档位后，该档保持到用户显式
  改回 `Auto`；下一轮不会自动恢复 Auto，也不会被旧决策记录重新调度。
  决策日志里每步应有一条 `origin … rank … -> provider/model effort …`。
- **工具续步**：0.2.17-agent.1 起，续步与首步走同一条同步捕获路径——每一步都按该步
  证据重新调度，不再出现「工具续步晚一拍、沿用上一档」的旧现象。若仍看到续步沿用
  旧档，按回归记录（附决策日志中相邻两条 step 记录）。
- **冷缓存第一轮**：能力解析在 `agent/created` 与 claim 计划里火忘预热，`current()` /
  `claimed` 仍只做同步 peek；因此宿主刚启动 / 刚启用插件后的首个 Auto 轮通常也能在
  捕获前给出具体档。真正的冷 miss 安全省略 `effort`（`mode=unsupported`），不阻塞、
  不伪造选择。
- **实机复测证据（2026-11-16，web profile，宿主 0.2.2-rc.3，插件 0.2.17-rc.1）**：
  会话 `session-943f7265…`（模型 `deepseek-account/deepseek-flash`，
  选择 `auto`）——turn 1 记录 `mode=unsupported`（冷缓存安全省略）、turn 2 记录
  `mode=auto effort=low origin=standard warmup=true`；宿主投影 `lastUsed.reasoningEffort=low`
  / `pending.reasoningEffort=auto`（该版轮末仍会写回逻辑 Auto；0.2.18-agent.2 起
  调度 Auto 不再有任何轮末写回，这条仅作历史证据）；只读路由
  `GET /effort-router/state?view=badge&sessionId=…` 返回 200 且 `last.mode=auto,last.effort=low`；
  宿主日志无 `agent/request proposed reasoning effort …` 与 `UNSUPPORTED_REASONING_EFFORT`。
- **实机复测证据（2026-11-16，web profile，DSH 0.2.2-rc.3，插件 0.2.18-agent.2，完整重启后安装）**：
  连续 Auto 会话 `session-f65bf558…`（`deepseek-account/deepseek-flash`，显式选 `auto`）走过
  turn 1 / step 1–3，三步决策均为 `mode=auto, effort=low`；step 1 的 `request/header` 为
  `reasoningEffort=low`，宿主日志无 `UNSUPPORTED_REASONING_EFFORT` 或 proposed-effort 拒绝。
  Session 日志只有一次 `model/selection`（seq 3，建立会话时显式 `select auto`），
  `turn/end` 后没有第二次 selection——调度 Auto 零写回。
  人工接管会话 `session-7b2c00e9…`：step 1 为 `mode=auto`，期间显式选择 `high`（seq 19）；
  后续 step 2/3 与下一轮 turn 2 / step 1 均为 `mode=manual, effort=high`，`turn/end` 后
  没有写回 `auto`；日志中的 selection 仍只有显式 `auto` 与显式 `high` 两次。
  注意宿主本次只为该会话记录了 step 1 的 `request/header`，后续步的档位证据来自插件
  full 视图的 `recent` 决策记录，而不是把缺省 header 当作通过。
  本轮尚未覆盖：same-step 模型切换的真实宿主（自动测试覆盖）、finished history 双宿主、
  多会话轨迹与后台标签休眠的真实视觉；留待产品出口验收，不用自动测试冒充完成。
- **Desktop 安装证据（2026-11-17 04:22，desktop profile，DSH 0.2.2-rc.3）**：
  出品人重启 Desktop 后，经 `plugin_manager` 的 `install_bundle` 安装
  `artifacts/dsh-effort-router-0.2.18-agent.2.tgz`（stage=enable、application=applied）。
  profile 依赖已指向该 artifact，安装版本为 `0.2.18-agent.2`，13 个 `lib/*.js`
  与源码哈希一致，`GET /effort-router/state?view=config` 返回 enabled=true、
  defaultLevel=auto、trajectoryAnnotate=true。
- **Desktop 动态 Auto 证据（2026-11-17 04:36–04:51，desktop profile，DSH 0.2.2-rc.3，
  插件 0.2.18-agent.2，安装后完整重启）**：当前会话
  `session-8666b805…` 的原生选择器为 Auto。重启后唯一 `model/selection` 是 seq 3251
  的显式 `select auto`；turn 9 的 `turn/start` 在 seq 3253，之后到 turn 9 结束、
  turn 10 启动之间新增 284 条 session 事件，**没有任何新的 `model/selection`**。
  turn 9 / step 26 时路由为 `mode=auto, effort=high, targetRank=3, mapping=nearest-up`，
  `request/header` seq 3259 为 `reason=resume, reasoningEffort=high`；`state.recent`
  的 turn 9 决策均为 auto/high。由此确认 `.2` 的 scheduled Auto 不再在轮内或
  `turn/end` 写回原生选择，请求仍按 concrete 档位发出。
- **冷启动 Auto 请求头条目证据（2026-11-19，web profile，DSH 0.2.2-rc.3，
  插件 0.2.19-agent.0）**：新会话 `session-5133a7ea…` 显式选择
  `deepseek-account/deepseek-flash/auto`，真实 prompt 跑完 turn 1 / step 1–2，
  两步均为 `mode=auto, effort=high`（engineering cues，targetRank 4）。落盘日志共
  32 个事件，`model/selection` 只有 seq 3 的显式 `auto`；`request/header` seq 12
  的 config 为 `{provider, model, reasoningEffort:'high', maxTokens:256000}`，
  含 99 个 tools 且可序列化；`turn/end` seq 30 为 `completed`，没有
  `non-JSON-serializable data` 或其它 error 事件。这同时验证了冷启动未解析能力时
  省略键、请求按 concrete 档发出、以及调度 Auto 无后续 selection 写回。
- **Desktop 安装证据（2026-11-19，desktop profile，DSH 0.2.2-rc.3）**：
  经 `plugin_manager` 的 `install_bundle` 安装
  `artifacts/dsh-effort-router-0.2.19-agent.0.tgz`（stage=enable、changed=true、
  application=applied）。安装版本为 `0.2.19-agent.0`，13 个 `lib/*.js` 哈希一致；
  `/effort-router/state?view=config` 返回 enabled=true、defaultLevel=auto、
  trajectoryAnnotate=true。该次安装的 pnpm 解析同时把无关的 billion-context 从
  0.1.214 升到 0.1.216，未改本插件源码。
- **未做**：Desktop 的 same-step 双模型切换、finished history、多会话轨迹、hidden
  后台标签与徽标视觉仍待产品出口验收；这些不能用自动测试或安装成功替代。
  本轮 Desktop 会话为手动档，未额外触发新的 Desktop Auto 轮；冷启动修复的实机
  证据来自 Web 影子 profile 与自动回归测试。
- **未实测宿主**：插件会拒绝加载并在日志给出
  `[effort-router] unsupported DSH runtime "…"`；升级宿主后必须先补该版本的契约
  证据，再往 `lib/runtime.js` 白名单里加。
- **失败判定**：日志出现 `agent/request proposed reasoning effort "…" after step
  preparation fixed "…"`，或请求被 `UNSUPPORTED_REASONING_EFFORT` 拒（说明 Auto
  哨兵泄漏）→ 视为回归，记下宿主版本与会话 id 反馈。
- **回滚**：移除 bundle 行并删除 `$DSH_HOME/profiles/<profile>/.effort-router/`。

## 5b. 质量实验（`qualityMode`，**默认 off**，仅在评估候选档时开启）

**为什么要人工看一眼。** 自动测试能证明“臂只改 ramp/cap、记录不含正文、off 不落盘”，
但“这条记录对应的真的是我刚才那次运行”只有人能在真实会话里对上。

- **怎么开**：插件配置加 `qualityMode: 'observe'`（只记 baseline）或
  `qualityMode: 'ab'` 加 `qualityExperimentId` 和 `qualityArms`
  （JSON 数组，每项 `{id, weight, briefRamp?, toolRamp?, maxEscalations?}`，
  必须含 `baseline`）。改完刷新页面。
- **预期**：
  - `off`（默认）：`/effort-router/state?view=quality` 返回
    `{contract:'QualityContract-v1', enabled:false, records:[]}`，profile 目录下
    **不出现** `quality.json`。
  - `observe`：记录只有 `arm:'baseline'`，**请求档位与未开启实验时完全一致**
    （对照 badge 最后一档）。这是“观察不改变行为”的核心验收。
  - `ab`：同一父会话（含其子代理）始终同一 `arm`；刷新页面或续轮后 arm 不变。
    记录里的 `actualEffort` 与请求头/badge 一致；`parentHash`/`sessionHash` 是
    64 位十六进制，**不含**原始会话 id、简报正文或工具输出。
  - 记录条数受 `qualityRecordLimit`（默认 2000）与 TTL（默认 14 天）约束；
    长期开启不应让 `quality.json` 无限增长。
- **失败判定**：observe 下请求档位与关闭实验时不同（说明“观察”悄悄改了行为）；
  同一父会话在不同步出现不同 arm（分组不稳定，ITU/ITT 都失效）；记录里出现
  正文片段或原始会话 id（隐私回归）；关闭实验后 `quality.json` 仍在写入。
- **回滚**：`qualityMode: 'off'` 并删除
  `$DSH_HOME/profiles/<profile>/.effort-router/quality.json`；决策日志
  （`state.json`）与本实验互不影响。
- **离线分析**：`node scripts/quality-report.mjs <导出的 json>`；回放数据会得到
  `reason:'no-counterfactual'`，这是正确行为，不是故障。
  （该脚本与 `scripts/lib/quality-stats.mjs` 只在仓库里，不随 npm 包分发。）

### 5b-0. 安装新版后如何确认“真的生效了”（0.2.19-agent.1 起）

热重载发生在**当前回合进行中**，但新实例要到下一次 `turn/start` 才 active。所以：

- 安装那一刻所在回合的后续步骤**不会**产生决策记录，`state.json` 与
  `?view=state` 都会停在安装前的最后一步——**这不等于安装失败**。
- 生效判据：**在 Desktop 里发一条新消息（新回合）**，再看
  `$DSH_HOME/profiles/desktop/.effort-router/state.json`，最新记录的 `step` 为 1，
  且带 `weightedErrorsRaw`/`weightedRepeatsRaw`（旧版没有这两个字段）。
- 顺手可查：`GET /effort-router/state?view=quality` 在默认配置下应返回
  `{"contract":"QualityContract-v1","enabled":false,"records":[]}`，且 profile 下
  不出现 `quality.json`。
- **失败判定**：新回合的记录仍缺 `weightedErrorsRaw`（装的是旧包或重挂载没发生）；
  或 `?view=state` 报 404（`apply` 没跑完）。

## 6. 复测记录（维护者填写）

| 版本 | 日期 | 第 1 项 轨迹胶囊 | 第 2 项 对话小注 | 第 3 项 Auto/手动 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 0.2.14 | 2026-10-18 | 通过（双向跨宿主） | 未测 | 通过 | 第 2 项待大版本升级时复测 |
| 0.2.15-rc.2 | 2026-10-18 | 未复测（无相关改动） | 未复测 | 未复测（无相关改动） | 第 4 项两半均已由 AI 在 Web 宿主实测：父 auto → 子 auto；父手动 max → 子 manual max |
| 0.2.15-rc.3 | 2026-10-18 | 通过（含子代理面板：裸 uuid 会话的胶囊恢复） | 未测 | 未测 | 修的是客户端会话身份（`session-` 前缀假设），子代理视图不再落到合并回退表 |
| 0.2.15-rc.4 | 2026-10-25 | 待出品人验收 | 未测 | 待验收 | 客户端增加了响应代次、Badge 会话归属与多 ledger 安全门；自动测试覆盖逻辑，视觉位置仍需人眼确认 |
| 0.2.15-rc.5 | 2026-10-25 | 未复测（无轨迹改动） | 未测 | 待验收 | Badge 改为只显示实际 effort，不再用目标 tier 冒充；调度修复不影响胶囊视觉，仍需出品人确认徽标空值表现 |
| 0.2.16-rc.1 | 2026-10-25 | 通过（出品人视觉） | 未测 | 待验收 | 整数 rank 改变调度目标；徽标标签仍只显示实际 effort，悬停新增 origin → target rank/tier → mapping |
| 0.2.16-rc.2 | 2026-10-25 | 未复测（无 UI 改动） | 未测 | 待验收 | 仅投影遥测与服务获取修复；请在决策日志确认新增 projectionsAvailable/todosAvailable/todoTransitions 字段，并确认真实会话路由无回归 |
| 0.2.17-rc.1 | 2026-11-16 | 未复测（无 UI 改动） | 未测 | AI 已在 Web 实机验证（见第 5 项证据） | 双路径 + 整轮 Auto；Web 侧已验「整轮 Auto、轮末回 Auto、只读路由正常」（当时语义；0.2.18-agent.2 起轮末不再写回）；「中途手动不被改写」由自动测试覆盖，请在 Desktop 按第 5 项顺手确认徽标实际档位 |
| 0.2.17-agent.1 | 2026-11-16 | 自动测试覆盖资源清理、会话切换与键盘操作；视觉待出品人确认 | 未测 | 待出品人验收 | 捕获时同步解析（不再 step/end 补写）；续步逐步重算；badge/config/trajectory 均带 AbortController；轨迹胶囊 Tab 可聚焦、Enter/Space 等价点击；冷缓存预热前移 |
| 0.2.18-agent.0 | 2026-11-16 | 与 0.2.17-agent.1 同代码；320/320 全绿 | 未测 | 待出品人重启 Desktop 后验收 | 首个推送版（0.2.17-agent.1 → 0.2.18-agent.0 仅版本治理 bump）；请在 Desktop 按第 5 项确认徽标实际档位、轨迹胶囊键盘操作与悬停/焦点样式 |
| 0.2.18-agent.2 | 2026-11-16（Desktop 安装 11-17） | 自动测试 369/369；视觉待出品人 | 未测（默认关） | Web RPC 与 Desktop 动态 Auto 均已验：连续 Auto / 人工保持 / 零轮末写回 | 安装经 plugin-manager，13 个 lib 哈希一致；Desktop 在安装后重启，seq 3251 后 284 条事件无新 selection；same-step 模型切换、finished history、多会话轨迹、hidden 标签的真实视觉仍待验收 |
| 0.2.19-agent.0 | 2026-11-19 | 自动测试 370/370；视觉待出品人 | 未测（默认关） | Web 冷启动 Auto 两步均为 high，请求头严格 JSON 通过；调度 Auto 仅一次显式 selection | 修复 own `reasoningEffort: undefined`；Web session-5133a7ea… 两步 Auto、turn completed；Desktop 经 plugin-manager 安装且 13 个 lib 哈希一致，本轮 Desktop 为手动档未额外触发 Auto |
| 0.2.19-agent.1 | 2026-11-25 | 自动测试 406/406；视觉待出品人 | 未测（默认关） | 待出品人验收 | 任意 N 档按位置归一化（max/ultra 同为 top 6）、净合成、maxEscalations 1..6、vendor 档位放行、raw 遥测、store LRU、质量实验 off/observe/ab；新增第 5b 项需人工确认 observe 不改变行为 |
|  |  |  |  |  |  |

---

_新增条目请写清「怎么开 / 预期 / 失败判定 / 回滚」，让任何一次复测都不需要
重新阅读代码。_
