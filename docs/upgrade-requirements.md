# 本地定制与升级保留要求

合并上游、升级 Pi SDK、重新安装依赖和制作便携包时，必须保留这里列出的行为。
不能用“上游代码已更新”作为删除修复的理由。只有替代实现通过相同回归测试后，
才可以移除旧实现。

## 2026-10-23：Claude 5.5 自适应思考

- 词易 `api.chiyi.cc` 的原生 `claude-opus-5-5` 和 `claude-sonnet-5-5`
  自定义模型缺少 `compat.forceAdaptiveThinking` 时，SDK 会发送旧式预算思考，
  服务端返回 `requires adaptive thinking` 400。
- 内置请求钩子将这两个模型的 `thinking.type=enabled` 改为 `adaptive`，
  删除 `budget_tokens`，按当前思考档位设置 `output_config.effort`。
  保留显式 effort、原生 adaptive 请求、关闭思考、输出上限和完整会话历史。
- 普通会话、Chat-only、子代理与 reload 共用既有内置兼容扩展。
  不写入用户 models.json，不分发用户凭据。其他端点和模型保持原行为。
- `npm run test:models` 和便携包复用构建检查必须包含自适应思考回归。

## 2026-10-21：元衡 Gemini 4 思考参数兼容

- `google-generative-ai` 的自定义 baseUrl 必须包含 `/v1beta`；仅填写网站根地址
  会使聊天请求收到 HTML。保存配置后应让旧模型运行时失效。
- Pi 1.2 未把 `gemini-4-argon` 识别为使用 `thinkingLevel` 的模型，会将所有启用的
  思考档位发成 `thinkingBudget: -1`。元衡原生接口的对照测试中，该参数出现
  60 秒无响应超时，而显式 `thinkingLevel: HIGH` 成功回复。
- `lib/gemini-4-thinking.ts` 是独立 Pi 扩展，当前部署于用户数据目录
  `~/.pi/agent/extensions/gemini-4-thinking.ts`，在发送前替换该模型的旧思考参数。
  必须保留用户数据目录内的扩展；不能通过清空扩展目录升级。
- 仅适配元衡的 `gemini-4-argon` 原生接口。保留用户选定的档位、输出上限、
  系统提示、工具及所有历史；关闭思考、显式原生档位和其他提供商保持原行为。
  SDK 已提供原生 `thinkingLevel` 时该扩展不再修改请求。
- `npm run test:models` 包含参数及扩展钩子回归。验收仍需实际高思考聊天、
  工具结果继续对话，以及原有会话重新加载；单次 OK 不代表上游持续可用。

## 2026-10-16：Claude 跨模型工具历史兼容

- 词易 Claude 使用原生 `anthropic-messages`；不要改回 OpenAI 协议。
- Gemini/GPT 通过 OpenAI 接口生成的历史工具 ID 可能以 `call_` 开头。
  `api.chiyi.cc` 会拒绝这些 ID，即使请求本身已经使用 Anthropic `/v1/messages`。
- `lib/anthropic-tool-ids.ts` 在发送请求前，将该端点的外来工具 ID 映射为稳定、
  不冲突的 `toolu_` ID，同时更新配对的 `tool_result.tool_use_id`。
- 保留原始会话 JSONL、工具参数、正文和原生 `toolu_` ID；禁止批量改写或删除历史。
- 普通会话、Chat only 和子代理均需加载此兼容处理；其他协议和端点保持原行为。
- 不可只看“模型连接测试通过”：必须测试带工具历史的继续对话及后续工具调用。

### 2026-10-21：跨 API 思考记录不得转成正文

- Pi SDK 1.2 会将其他 API 的助手 `thinking` 块转换成普通文本，再发给 Claude。
  `lib/anthropic-foreign-thinking.ts` 在请求上下文投影阶段阻止这种转换，
  仅作用于 `api.chiyi.cc` 的原生 Anthropic 请求。
- 只移除发送副本中来自其他 API 的 `thinking` 类型块，不按词语筛选正文；
  用户消息、正式回答、工具调用与结果、系统规则、原生 Anthropic 思考与签名不变。
  原始会话文件及其中的思考记录必须保留。
- `createAnthropicToolIdsExtension()` 注册该上下文钩子，普通会话、
  Chat-only、子代理及 reload 均由集成测试覆盖。
  当前运行版通过用户目录 `extensions/anthropic-foreign-thinking.ts` 加载；
  内置修复与独立扩展并存时应幂等，不得重复改写。
- 在原失败会话副本上，同一 Opus 5.5、同一原始提问经过该修正后得到
  `end_turn` 和真实业务回答；不是空白聊天的 OK 测试。
  不能将这条证据推广为所有上游拒绝都能或都应绕过。

升级与打包前必须运行：

```powershell
npm run test:models
```

此检查必须保留在构建命令及发布工作流中。若新版 SDK 改变请求结构或扩展钩子，
先修复适配并通过测试，再生成发布包。不得跳过失败检查继续发布。
`build-portable.ps1 -SkipBuild` 也必须运行该检查，不能因为复用构建产物而绕过。

### Claude 系统文档索引兼容

- 已验证 `api.chiyi.cc` 会在 system 中同时出现 `docs/custom-provider.md` 和
  `pi packages (docs/packages.md)` 时返回 extra-usage 400；相同内容放在用户消息
  或工具结果中可以成功。不能把这类错误统一解释为 Key 额度耗尽。
- `lib/anthropic-system-docs.ts` 仅在该端点的原生 Anthropic 请求发送前，把可识别的
  Pi SDK 内置 `<docs>` 索引替换为 README、docs、examples 路径和按需完整阅读指令。
  保留 Pi 身份、项目规则、技能、自定义提示、扩展附加规则、缓存字段及所有会话历史。
- 通过现有请求兼容钩子覆盖普通会话、重新打开的旧会话、reload 和子代理；
  自定义 Chat-only 提示及其他端点不应被改写。不得改成伪装 Claude Code 客户端。
- 构建前的 `npm run test:models` 和 `-SkipBuild` 必须包含系统文档回归；
  `test:billion-context` 及打包后插件测试必须确认请求仍为按需文档形式。
- 升级 SDK 若改变内置索引结构，必须重新检查适配并验证实际工具调用；
  不得删除失败测试、清空历史、停用十亿上下文插件或恢复被拒绝的固定索引。

### 与十亿上下文插件共存

- 2026-10-16 已用实际安装的 `billion-context@0.1.197` 验证：原生 fetch 拦截、
  本地代理解析与序列化、压缩工具注册、历史工具 ID 配对和新工具调用可以共同工作。
- `npm run test:billion-context` 使用临时配置、临时代理状态和本地模拟模型，
  不读取用户对话，不修改用户的插件设置。可用 `PI_WEB_BILLION_CONTEXT_DIR`
  指定待测插件目录；默认读取全局 Pi 安装目录。
- 发布工作流安装固定版本插件并执行此测试。插件升级后需使用新版本重新验证，
  不可用停用插件替代兼容性修复。
- 打包后执行 `node scripts/verify-billion-context.mjs --app-dir <包目录>/app`，
  经实际编译后的 HTTP 服务复测，避免只验证源码却发布了旧构建。
- 此检查覆盖短历史请求路径，不代表已验证所有长上下文压缩阈值及摘要质量。

## 2026-10-16：重发旧消息保留当前模型

- 同一对话切换模型后，编辑/重发旧用户消息必须使用当前选择的模型及思考档位。
- 重发导航会回到旧消息之前，不能因此丢失后续的 `model_change` 选择记录。
  `navigate_tree` 的 `preserveModel: true` 在导航成功后，将当前模型写到新分支，
  再恢复当前思考档位；导航被取消时不写入。
- 此标记只用于编辑/重发；普通分支浏览保持原行为。
- 提供商报错或连接超时后再次重发、刷新或重开会话，仍必须保留当前选择。
- `lib/resend-model.integration.test.mjs` 用真实 SDK 验证失败、重开及后续成功请求；
  `hooks/resend-model.test.mjs` 验证浏览器编辑发送路径确实传入保留标记。
- 构建与 `-SkipBuild` 均须执行 `npm run test:models` 所包含的回归检查。
- 打包后执行 `node scripts/verify-resend-model.mjs <包目录>/app`，验证实际 HTTP
  路径在 400/504 后重发、刷新及进程重启仍保留选择，并能继续成功响应。

## 2026-11-11：模型设置页自动检测（便携版 1.9.1）

- 自动检测直接做在原有的模型设置页面（`components/ModelsConfig.tsx`），不另开添加弹框；
  新建与编辑 Provider 用同一页面，两种情况都必须生效。合并上游改动这个文件时，
  保留 `ProviderDetail` / `ModelDetail` 中的自动检测逻辑，逻辑本身放在
  `components/model-auto-check.ts`，界面片段放在 `components/ModelAutoCheckUi.tsx`。
- Provider 页面打开即拉全部模型，并对已添加的每个模型实际调用一次；URL、Key、API、
  Headers 改动后停手 0.8 秒重测；页面开着时每 60 秒刷新列表，新模型标「新」。
- 模型页面打开即实际调用一次，显示耗时或具体失败原因。
- 拉取或调用失败时显示具体原因（域名、连接、超时、证书、401、403 余额不足、404、
  返回网页等）、服务商原话及试过的地址，不能退回只显示 "fetch failed"。
- 当前接口调用失败、换接口类型或 `/v1` 写法可以调通时，自动修正并立即保存，
  页面一行说明并可撤销；全部模型同样修正时改 Provider，否则只写模型级 `api` /
  `baseUrl`（Pi SDK `ModelDefinitionSchema` 支持）。撤销后不再自动修正，直到连接设置变化。
- 勾选的上游模型先实际调用，只有通过的可以添加；添加后立即保存，并按用户预设
  （同名模型或同系列最新模型的 reasoning / input / contextWindow / maxTokens / compat /
  thinkingLevelMap / headers）生成配置。
- 检测结果写入 `~/.pi/agent/model-health.json`（插件服务 `server/model-health` 的
  `/probe`、`/test`、`/record`），只记录与已保存配置一致的那次检测。服务不存在时退回
  `/api/models-config/discover` 与 `/api/models-config/test`，页面仍可用。
- 不得恢复 1.9.0 的 `model-quick-add.js` 弹框；页面提醒（小圆点、新模型提示、
  右上角失败小字）由 `portable/plugins/web/model-health-ui.js` 负责。
- 打包后 `scripts/verify-model-health.mjs` 验证提醒脚本注入、服务可用、错误具体、
  外部来源被拒绝、`/balance` 可用。

## 2026-11-12：中转余额（便携版 1.9.2）

- 余额由插件服务 `server/model-health` 查询（`fetchBalance`），用模型同一个 Key，不花额度。
  按顺序自动识别：Sub2API `/v1/usage`、New API / One API `/api/usage/token`、
  OpenAI 账单接口 `/v1/dashboard/billing/subscription` + `usage`；OpenRouter、DeepSeek、
  Moonshot、SiliconFlow 按域名走各自接口；Anthropic / OpenAI / Google 官方直接显示不支持。
  这些路径上的 401/403 当作「不支持」，只有网络错误才报失败（Key 错误由连通性检测报告）。
- 金额单位跟随接口（USD → $，CNY → ¥，其他写单位），New API 额度按 500000 = $1 换算。
- 结果存进 `model-health.json` 的 `balance` / `balanceAccount` / `balanceHosts`，
  `/status` 返回 `balances`（按 Provider 名）和 `settings.lowBalance`；`POST /balance`
  （provider 名或当前 baseUrl/apiKey，`maxAgeMs` 复用）与 `POST /settings {lowBalance}`。
- 同一中转上同时读到的余额完全相同即视为同一账户（`balanceAccount`），左栏标 ↔、
  页面写「同一账户」、低余额提醒只出一条；用量（今日、累计、每日、模型）按 Key 分开。
- 余额低于提醒线（默认 5，单位跟随接口，Provider 页「明细」里改）时右上角一行小字，
  不自动消失，关闭后到余额恢复前不再出；充值后自动消失。
- 显示位置：对话输入框下方当前模型旁（`components/ProviderBalanceChip.tsx`，
  供应商 · 余额，悬停看今日/累计，点击刷新，回复结束后自动刷新）；Provider 页状态行下
  （`BalanceLine`，明细含近 7 天、各模型用量、提醒线）；模型设置左栏 Provider 名旁。
- 403 余额不足等 `quota` 错误后面附上当前余额（服务端 `computeStatus`、Provider 页错误框、
  模型页测试结果）。

## 2026-11-13：上游 0.16.0 与中转名称（便携版 1.9.3）

- 合并上游 Pi Web 0.16.0（pi 1.5.2）。冲突处两边都保留：会话文件夹/排序与上游已读同步
  （`readAt`、`read` 动作）；`navigate_tree` 的 `preserveModel` 与上游 Stop 处理；
  模型页 Provider 详情保留自动检测、余额、自动保存，同时有上游的 Display name 与 Provider ID。
- 中转名称：插件服务 `POST /site-name {baseUrl}`（`siteName`）只读公开接口、不带 Key：
  Sub2API `/api/v1/settings/public` 的 `site_name`、New API / One API `/api/status` 的
  `system_name`，都没有再读首页 `<title>`（取分隔符前一段，去掉「官网」）；官方 API 按域名
  直接命名。默认名（New API、Sub2API 等）和空标题不用。结果按站点缓存 6 小时。
- 前端（`detectSiteName`，`components/ModelsConfig.tsx`）：新建 Provider 或改了 Base URL 且
  Display name 为空时自动填入（重名加序号）；打开已保存的 Provider 不改动，名称不同时在输入框
  下给一个「使用识别到的名称」按钮。服务未运行时什么也不做。
- `scripts/verify-model-health.mjs` 用本地假中转覆盖这几种识别方式。

## 2026-11-18：上游 0.17.0（便携版 1.9.4）

- 合并上游 Pi Web 0.17.0（pi 1.5.2，依赖不变），无文本冲突。合并后便携版相对上游的差异与
  1.9.3 相对 0.16.0 的差异逐行一致，本地新增（会话命名、自动检测、余额、文件夹、语音输入等）全部保留。
- 上游设置页「后台推送」改成一行；会话命名区块仍在其上方。上游删除的界面文案键，合并后无本地代码引用。
- 插件依赖的 `config-sidebar-*`、`models-sidebar-*`、`chat-input-textarea` 类名 0.17.0 未改动。
- 本机 `npm test` 中 Windows 环境相关（符号链接、junction、Git 等）的失败数与纯上游 0.17.0 一致，
  合并未新增失败；`npm run test:models` 全部通过。

## 2026-11-19：同名 Provider 的检测圆点（便携版 1.9.5）

- 多个 Provider 用同一个 Display name（例如 Claude / GPT / Gemini 都叫「词易」）时，左栏圆点按名字查找，
  全部显示成最后一个同名 Provider 的结果：测试通过的 Provider 仍显示红点。现在同名的按 models.json 顺序
  （与左栏一致）逐个对应，并核对模型行数；没有记录的条目会去掉旧圆点。「查看」新模型也打开正确的 Provider。
- 模型页测试完成后刷新圆点的延迟从 400ms 改为 150ms。

## 2026-11-28：上游 0.18.0 → 0.20.0（便携版 1.10.0）

- 依次合并上游 Pi Web 0.18.0、0.19.0、0.20.0（pi 1.5.2 → 1.7.0，Next 16.4.6）。本地新增（会话命名、自动检测、
  余额、文件夹、语音输入、同名 Provider 圆点等）全部保留；`scripts/patch-pi-retry.mjs` 的锚点在 pi-ai 1.7.0 仍存在。
- 上游删除了 `lib/session-title.ts`（本地已拆成 `session-title-analysis/-runtime/-settings/-state`）。上游 #1781
  （围栏标题读成 info string）不影响本地解析：`parseTitleAnalysis` 在任意文本里找 JSON 对象；已补回归测试。
- 会话行改为整行可拖动（上游 0.19），行内链接不再单独设 `draggable`；文件夹行高度并入上游 0.20 的
  `rowHeightsFor`，「显示更多」行随上游改为 24px（手机 36px）。
- 便携启动器检查更新先走 `github.com/<repo>/releases/latest` 的跳转取版本号，不再依赖未登录的 REST API
  （同一出口 IP 每小时 60 次，走共享代理时常被用完，导致 403）；网页方式失败才回退 API，并在设置了
  `GITHUB_TOKEN`/`GH_TOKEN` 时带上。下载、SHA256 校验、回滚流程不变。
- 测试夹具：`lib/subagent-parent-completion.integration.test.mjs` 关闭自动命名（否则多一次假模型调用）；
  `lib/rpc-manager-user-message-entry.integration.test.mjs` 清理临时目录加重试（Windows 负载下偶发 ENOTEMPTY）。
- 本机 `npm test` 的失败均为 Windows 环境相关，且同样出现在纯上游 0.20.0 或便携版 1.9.5 的基线中；
  `npm run test:models` 全部通过，`tsc --noEmit` 无错误。

## 2026-12-14：上游 0.21.0 → 0.22.2（便携版 1.11.0）

- 依次合并上游 Pi Web 0.21.0、0.22.0、0.22.1、0.22.2（pi 1.7.0 → 1.10.0，Next 16.4.6 → 16.5.1，
  React 19.2.4 → 19.3.1，Tailwind 4.2.2 → 4.3.5，undici 8.12.3 → 8.12.4）。
- 便携版全部定制（会话独立命名、模型配置失效刷新、重发保留模型、Claude 5.5 自适应思考/外来思考过滤/
  跨模型工具 ID/系统文档索引、模型自动检测与余额/中转名识别、侧边栏分组与文件夹拖拽归档、语音输入等）
  全部迁移并适配上游模块拆分（`lib/agent-session-wrapper.ts`、`lib/agent-events.ts`、`lib/sidebar-menus.ts`）。
- 适配上游严格类型化多语言及新增语言包：为韩语（`ko.ts`）和俄语（`ru.ts`）补齐全部便携版自定义文案键，
  五种语言包（`en` / `zh-CN` / `zh-TW` / `ko` / `ru`）键集合完全一致，`tsc --noEmit` 与 `eslint .` 零错误。
- 插件依赖更新：便携版离线语音识别（`portable/plugins/server/voice-asr`）升级 `sherpa-onnx-node` 2.0.0 → 2.0.4、
  `ws` 8.22.0 → 8.23.2；`billion-context` 共存验证基线升级至 0.1.219 并通过测试。
- `scripts/patch-pi-retry.mjs` 的锚点在 pi-ai 1.10.0 仍存在且自动应用通过；`scripts/build-portable.ps1` 的
  `-SkipBuild` 门禁补齐 `anthropic-foreign-thinking.test.mjs` 与 `gemini-4-thinking.test.mjs`。

## 2026-12-14：网页检查更新防 403 限流（便携版 1.11.1）

- 同步 `portable/launcher/Program.cs` 的抗限流策略至网页端 `lib/app-control.ts`（`/api/portable-update`）：
  先通过 `HEAD https://github.com/<repo>/releases/latest`（`redirect: "manual"`）读取跳转标签并 `HEAD`
  校验当前平台归档及 `.sha256` 存在，完全不消耗 `api.github.com` 匿名每小时 60 次配额；仅在网页查询
  失败或最新资产未就绪时才回退 REST API（并在设置了 `GITHUB_TOKEN`/`GH_TOKEN` 时自动附带鉴权头）。
- `lib/app-control.test.mjs` 新增跳转解析、资产 404 回退、错误带 Token 回退回归测试。

## 2026-12-16：节点优选与 GPT 用量（便携版 1.11.2）

- Windows 和 macOS 均须将 `portable/plugins/web/pi-proxy-opt.js` 与 `gpt-usage.js` 打包到 `app/plugins/web/`。
- 节点优选依赖另行运行的本地 `gh-turbo`（管理端口 18080、分流端口 18110），支持 Google / GPT 独立测速和切换。不得随包分发个人节点配置，未主动绑定时不改写 Pi Web 代理设置。
- 输入框旁显示已连接的 Codex 账号额度和本会话最近一次 GPT 请求的 Token 用量，两者分开显示。通过同源 Pi Web 接口查询，不保存凭据。

## 2026-12-24：上游 0.25.0、文件夹默认显示最新 2 条与自动更新网络优化（便携版 1.14.0）

- 合并上游 Pi Web `0.25.0`（pi `1.11.0`、Next `16.5.1`、依赖不变）：就地折叠长思考/工具卡/代码块、
  `entry labels` 展示、i18n/KaTeX 按需懒加载、命令输出增量推送、跨版本页面自动重载、启动前 fail-closed
  轮换 `.next/prerender-manifest.json` 与 `.next/server/preview-props.json` 等。保持删除上游桌面
  workflow，全部本地定制（含 1.13.0 内置 `agent-purge` 插件与 21 套人设）完整保留。
- 左侧会话树文件夹展开默认只显示最新 2 条会话（`FOLDER_SESSION_VISIBLE_LIMIT = 2`），其余折叠为缩进的
  `folder-more`「显示更多 / 收起」行；运行中、未读或当前选中的较旧会话仍保持可见；收起文件夹后自动重置
  展开窗口，再次打开恢复默认 2 条。
- 便携版自动更新网络优化（`portable/launcher/Program.cs` 与 `lib/app-control.ts`）：
  - 启动器按优先级自动路由外网请求并粘性缓存可用通道：环境变量代理 → `~/.pi/agent/settings.json` 的
    `httpProxy` → Windows 系统代理 → 本机常见存活代理端口探测（10808/10809/7897/7890/18110/2080/20171/1080）
    → 直连回退；本地回环健康探测强制直连（`UseProxy = false`）。
  - 下载移除 30 秒总超时误杀，改为响应头 45s / 读空闲 45s / 总时长 30m 分离超时 + 手动重定向跟踪 + HTTP
    `Range` 断点续传（`.part` 临时文件）与进度感知路由切换，`--self-test` 包含本地断点续传自测。
  - `github.com/releases/latest` 与资产存在性检查改用 `AllowAutoRedirect = false` 直读 302 跳转头并加
    瞬时错误自动重试，避免单次闪断跌落受限 REST API 触发 403。

## 已有行为

- 保留 `scripts/patch-pi-retry.mjs` 的临时网关错误重试及其回归测试。
- 保留便携启动器的下载校验、失败回滚、运行中会话保护与更新后启动验证。
- 保留会话独立命名模型、地区标记和手动标题优先。
- 发布后的自动更新必须实际安装并启动新版，不能只检查更新发现。
  详见 `docs/portable-release.md`。
