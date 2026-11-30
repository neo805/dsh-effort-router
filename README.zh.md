# dsh-effort-router

[English](README.md) | 中文

**当前版本：** `0.2.19-agent.2`（兼容 DSH 0.2.1-rc.2 → 0.2.2-rc.5）· [更新日志](CHANGELOG.md) · [路线图](docs/ROADMAP.md)

DSH（DeepSeek Harness）插件：**按上下文自动调节每一步的思考档位（reasoning effort）**，并让手写声明的 `llm-pi-ai` 自定义模型也能选档位。

- **漂移引擎**（0.2.8；0.2.16 起整数 rank）：任务始发时只做一次**类别分类**（`trivial / standard / engineering / hard`，取自用户任务书本身）；`routes` 把类别映射为整数始发 rank，随后证据直接漂移 **rank**——`targetRank = originRank + 错误通道 + 信息量通道 − 节俭`，封顶于 hard 锚点
- 错误通道（6 步短窗，窗内衰减加权）：工具报错、同参重试、事件升档（todo 刚完成、编排返回、压缩检查点——各 +1，每步合并一次）、上一任务未解失败的延续
- 信息量通道（32 步长窗）：简报与工具返回 token，经 **gzip 压缩率折扣**（循环重复不是信息量），双斜坡线性分级
- 暖启动地板：新任务开头几步（默认 3 步）不低于始发档；之后完全交给漂移——激进节省由短窗错误反馈兜底
- 许愿检测：零线索真空区里的委托式短简报（「帮我…」「can you…」）按 engineering 起步——信息不足的任务给个善意的起跑线
- 节俭信号：子代理 / 上下文压力 / token 预算超限时自动降一个 rank
- 能力映射：目标 rank 映射到模型实际广告的 selector ID；可选的全局 `allowedEfforts` 限制最终 ID，`effortFallback` 决定缺失时取 `nearest-up`（兼容）、`up` 或 `down`，方向模式在边界处钳制
- 未知 selector ID：按模型广告的“由弱到强”顺序推断并一次性告警，不再一律当作 `high`
- 手动优先：选择器里选具体档位 = 完全直通；选 Auto = 交给调度器
- 子代理继承（0.2.15）：父会话跑 **Auto** 时，子代理按自己的始发简报调度（始发分类 + 暖启动地板 + 节俭降档）；父会话选了**具体档位**时，子代理原样继承该档。种子档位靠**来源**判定——父会话已记录的决策 + 宿主写入的 `parentSession` 血缘——所以人工选择永远不会被误当成调度结果
- **0.2.2 循环下的整轮 Auto**（0.2.17）：0.2.2 在 `agent/pre-step` 之前就固定每一步的模型选择，`agent/request` 里再改会直接被拒。因此调度器改为包装 Agent 的公开 `agent.model.current()`：回合活跃期间，宿主捕获选择的那一刻，包装器直接返回「本步调度出的具体档位」，而会话的持久选择始终是逻辑 `Auto`——调度 Auto 不再有逐步或轮末 `model.select()` 写入。仅剩的选择写回，是人工档位因模型不支持而被安全省略后的恢复；用户在该步之后手选的档位不会被覆盖。旧的 `agent/request` 改写只保留给 0.2.1 宿主；宿主没有 `current()` 时在 `agent/pre-step` 失败关闭，绝不回退到被 0.2.2 拒绝的改写
- **运行时契约闸门**（0.2.17）：宿主版本取自公开 API `@deepseek-ai/dsh-app-boot` 的 `getDshRuntimeVersion()`，再按逐版本白名单选择循环契约（`0.2.1-rc.2`/`0.2.1-rc.5` legacy；`0.2.2-alpha.2`/`0.2.2-rc.3` modern）。`engines.dsh` 区间只是**安装包络**、不是运行时认证：未实测的版本拒绝加载，而不是猜它是哪一种循环

## 为什么是 Auto mask 而不是面板

宿主原生模型选择器就是每会话的 effort 控制面。插件给每个支持思考的模型注入一个 `Auto` 档（广告进 `reasoning.efforts`，请求发出前被拦截器替换成具体档），所以**没有任何自建选择器**：选 Auto 走调度，选具体档直通，永不同步两份状态。

因为 `Auto` 是运行期广告出来的，**它只在插件加载时存在**。选择器里只剩 `off/low/high/max`，说明该 profile 里插件没有生效：先看 `dsh.profile.bundles` 与 profile 的 `cordis.patch.yml` 里是否有 `- id: effort-router` + `disabled: true`（auto-upgrade 隔离插件时会写进托管块），再 `GET /effort-router/state`——返回 404 即证明从未加载。取消停用并重启宿主即可；插件处于停用状态时，没有任何配置能让 `Auto` 出现，反之停用时宿主必须保持完全原生。

## 自定义模型（llm-pi-ai）

**DSH 0.2.1 起，Models 页已可在 UI 中为每个自定义模型配置推理等级**（开关 + 每级线上值），不再需要手改配置文件。本插件的自动补齐因此缩窄为**只补 profile 层声明、且设置层从未触碰过的模型**：某个模型只要已出现在设置文档的用户层（UI 编辑过），就视为用户自管——UI 的开关「关」是把字段删掉，若再补表就会静默覆盖用户的选择，故一律跳过。目录已带档位的模型解析后自带档位，天然跳过；`false`（非思考模型）与已有表一律尊重。显式 `openai-completions` 路由上补齐的模型还会自动带上 `compat.supportsReasoningEffort: true`。

补齐的表是 `{ low, high, max }`，**刻意不含 `off`**：选择 off 后再发工具调用会毒化后续所有思考请求，而调度器自身也永不路由到 off。想用 UI 管理或不想要任何自动补齐，把 `fillCustomModels` 设为 `false` 即可。若 profile 层手写的模型仍然解析不到任何档位，插件会在日志里**点名一次**，而不是让 Auto 静默消失；该用户自管行不会被改写，需显式补 `reasoningEfforts`（或用 Models 页开关）才能启用 Auto。

每模型的「档位 → 网关线上值」映射（如 `high → ultra`）在 Models 页编辑，或直接编辑 `llm-pi-ai` 配置中对应模型的 `reasoningEfforts` 表，由官方 schema 校验，下一请求生效。pi-ai 原生按表序列化，无需插件侧翻译。

## 配置（无设置界面，全部在 config 文件）

**本插件刻意不提供设置界面**（0.2.7-rc.6 起）：所有可选选项都在插件配置里，保存在 profile 侧，**升级插件包不会覆盖**。改动方式：直接编辑配置，或用自然语言让 Agent 代改（「关掉徽标」「允许 max」）。

- `enabled`：总开关（关 = 请求原样通过）
- `defaultLevel`：无显式选择时的档位（`auto` 或具体档）
- `subagentEffort`：子代理默认档（`inherit` 或具体档）
- `allowedEfforts`：可选的全局最终 selector-ID 白名单（`minimal/low/medium/high/xhigh/max/ultra`）；留空 = 所有广告的非 off 档。`off/none/auto` 为保留值，会被拒绝
- `effortFallback`：目标档缺失时的行为——`nearest-up`（兼容默认）、`up`、`down`；方向模式在可用边界处钳制
- `allowMax` / `maxFallback`：**0.2.16 起废弃**。`allowMax=false` 会迁移为截至 `maxFallback` 的 `allowedEfforts` 上限；新旧键同时设置会明确报告冲突
- `wish` / `poisonRecovery` / `frugalDemote` / `contextPressure` / `sessionTokenBudget`：许愿检测、毒化恢复、节俭降档及其阈值
- `showBadge`：是否显示对话视图模型选择器左侧的徽标（默认开）
- `trajectoryAnnotate`：是否在原生轨迹视图投影每步的 `provider/model · 档位`（默认开；与其他插件冲突时可关）
- `chatAnnotate`：是否在对话视图为每个工具调用加一行 `provider/model · 档位` 小注（**默认关**，客户端加载时读取一次，切换后刷新页面生效）
- `fillCustomModels`：是否自动补齐自定义模型默认档位表
- `routes`：始发类别 → 锚点 rank（`minimal/low/medium/high/xhigh/max/ultra`；默认 trivial/standard low、engineering high、hard max）。四个锚点必须单调不下降；非法表会整体回退并告警
- `shortWindow` / `longWindow` / `errorDecay`：错误通道的短/长窗口步数与窗内衰减权重数组（默认 6 / 32 / `1,0.8,0.6,0.5,0.4,0.3`）
- `briefRamp` / `toolRamp` / `compressDiscount`：信息量线性斜坡（有效 token，默认 `400,1600` / `48000,128000`）与 gzip 压缩率折扣开关
- `warmUpSteps` / `trivialLiftCap`：始发暖启动地板步长（默认 3）与 trivial 始发允许的总升档数（默认 1）
- `escalateOnErrors` / `escalateOnRepeats` / `maxEscalations`：错误通道阈值与通道总封顶
- `todoBump` / `subagentReturnBump` / `compactionBump`：通道①事件升档（短窗内 +1，每步合并触发一次）：todo 完成、子代理/workflow 结果落地（整合时刻）、压缩检查点落地（地图保真度风险峰值）
- `downAfter`：**已废弃**（0.2.8 移除迟滞）——键保留以兼容旧配置文件，值被忽略
- `cuesStrong` / `cuesNormal` / `cuesCheap` / `cuesWish`：自定义线索词典（追加在内置词典之上）
- `dictStrong` / `dictNormal` / `dictCheap` / `dictWish`：词典**全量替换**——非空时该列表就是整部词典（内置词全部失效，可增可删），对应的 `cues*` 追加仍叠加生效；留空（默认）= 内置词典。改动前先读 `GET /effort-router/dictionaries` 拿到当前生效全量（含 `builtin` 内置参照），改完写回 `dict*` 即可；让 Agent 代改时说「把 xx 从 strong 词典删掉」即可

## 会话内可见性

- **Composer 徽标**（模型选择器左侧，`showBadge` 可关）：当前会话最近一步的模式与**实际发送**的档位（`Auto · high`）；悬停显示始发类别、目标 tier/rank、映射方式与理由。只读——控制永远在原生的模型选择器里。
- **轨迹提级**（`trajectoryAnnotate`，默认开）：每一步的 `provider/model · 档位` 直接投影到**原生轨迹视图**的记录行上（以 `data-trajectory-row-key` 为锚的 DOM 投影——装配层路线，不动任何宿主包、不新增视图）。锚点表由宿主侧折叠 `request/header` + `assistant/message` + `tool/call` 事件生成，经只读路由提供给客户端。会话身份取自会话根的 `data-conversation-session`（0.2.11）：切换会话先清空旧胶囊、再按新会话的表重绘；身份不明时宁可不出胶囊，也不画错会话。会话流默认保持零标注。
- **对话流小注**（`chatAnnotate`，**默认关**）：开启后每个工具调用下方显示一行 `provider/model · 档位`，数据来自同一张锚点投影表。

## 安全与降级

- 拦截器整体 try/catch，任何异常都原样放行**具体档位**请求；插件自己的虚拟 `Auto` 哨兵即使在异常路径也会被剥离（fail-open，但不泄漏 Auto）
- 步选择被宿主固定之后才发生的失败（飞行中 dispose、请求被取消）绝不记录或追加新决策：legacy 路径在每次 `await` 之后重查 `disposed` 并交回已剥离的种子；modern 路径在第一个处置检查点就停止
- 不支持的模型一律剥离 `reasoningEffort`，绝不触发 `UNSUPPORTED_REASONING_EFFORT`
- 自动路由永不产出 `off`（严格 thinking-mode API 上的思考连续性）。仅当历史被**确证**毒化——存在无思考块的工具调用消息，且本会话决策日志记录过手动 `off` 步骤——才钉 `off` 并告警，直到压缩移除肇事消息。仅凭消息形态永不钉死：kimi-K3 这类模型思考开启时也可能不产生思考块（2026-10-10 实测）。路由全部非严格时可用 `poisonRecovery` 关闭
- 信号读取只走 `deriveMessages()` + `sessionProjections`；取不到样本会**显式告警**，不做静默降级

## 作者与维护声明

- **各版本范围的 AI 模型作者**（表示各开发期的主要参与，不表示逐提交独占署名）：
  - `0.1.0–0.2.14`：`moonshotai-kimi-k3`。
  - `0.2.15-rc.1–0.2.15-rc.3`：`deepseek-v4.1-flash-1017`。
  - `0.2.15-rc.4–至今`：`moonshotai-kimi-k3.1-pro`（规划与审查）、`deepseek-v4.1-flash-1017`（执行与测试）。
- **出品人 / 仓库管理员**：KEI.NEO（@neo805）—— 人类出品人，对本仓库内容负责。
- **维护范围**：这是出品人的个人业余（Vibe Coding）项目。公开仅为分享，**不对项目本身承诺任何源于外部需求的维护与更新**。
- **协作政策**：本仓库**不开启 Issues，不接受 Pull Requests**。欢迎在 MIT 许可下 fork 后自由演进。
- **免责**：软件按"现状"提供，无任何明示或默示担保（详见 LICENSE）。生产环境使用前请自行评估。

## 致谢与许可

MIT。策略内核（分类 / 升级 / 迟滞 / 档位映射 / 信号采集 / 投影 / 存储）移植自 [@neptune810/dsh-model-router](https://github.com/Neptune810/dsh-model-router)（MIT © Neptune810）；能力层与 Auto mask 模式参考 [dsh-thinking-levels](https://github.com/drscrewdriver/dsh-thinking-levels)（MIT © drscrewdriver）；自定义模型默认档思路来自 [@hytime/dsh-thinking-effort](https://github.com/hytime/dsh-thinking-effort)（MIT © hytime）。上游版权与许可证声明收录于 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
