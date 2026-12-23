<!-- handoff: head=b52c59d branch=fix/overlay-position updated=2026-12-23T15:15:00+08:00 by=claude-opus-5-6 -->
# HANDOFF：译屿 / Islet Translate

> 本文给接手的 Agent 或开发者用，按顺序读完即可开工。与其他文档冲突时，以本文和第 2 节「文档地位」表中的权威文档为准。本文只写现状，不写流水账：进度写进 `CHANGELOG.md` 和 [`docs/history.md`](docs/history.md)。

## 0. TL;DR
- 是什么：译屿（Islet Translate），Chrome MV3 网页翻译扩展，WXT 0.21 + React 19 + TypeScript strict + Vite 8 + CSS Modules；独立新扩展，不读取、不迁移旧扩展数据。
- **最近一次交接（2026-12-23）：发版 v0.8.0**，方案、未验项与步骤见 [`docs/plans/release-v0.8.0.md`](docs/plans/release-v0.8.0.md)。M3e 已完成：PR2「Google 出错时一键改用 Chrome 本地翻译」见 #116，自动化只用假的 `Translator`；真实 Chrome 里切换到本地翻译已验过（2026-12-22），出错时的那个按钮还没在真实环境遇到。YouTube 字幕的最小原型已验证可行（#115，原型脚本没有合并，分支已删除）。全量审查批次 A 的 PR 1（图表不翻译、公式留在句子里，#117）与 PR 2（密钥离开输入区就保存、显示明文的密码框不翻译、Gemini 截断的译文不缓存，#118）已完成，方案与实施记录见 `docs/plans/batch-a-fixes.md`，手验步骤见该方案「验证与回滚」；YouTube 双语字幕的 PR 1（上传字幕的双语显示与设置开关，#119）、PR 2（播放器按钮，#120）与 PR 3（自动字幕，#122）已完成，手验结论见第 4 节。网页抢注元素名就能拿到灵岛、划词卡片、指令台、区域选择框内容的问题已修复（#121），方案与实施记录见 `docs/plans/ui-host-shadow-leak.md`，待用户按该方案「验证与回滚」里的手验过一遍。
- 停在哪：**v0.8.0 已发布**（以 GitHub Release 页为准；Releases 里还没有它时，按方案第 2 步先经用户确认再推标签；内容为 Chrome 本地翻译、YouTube 双语字幕、批次 A 主体、批次 B 与脱离文档流修复）；v0.7.0（发版 PR #103，M4 收尾：思考档位与额外参数 #92、翻译风格 #93、术语库 #95、术语导入导出 #99、输入翻译 #100、润色 #101、首次安装引导 #102）；v0.6.0（#89）为体验债小批必做项收尾（AI 逐段显示 #83、撤回重译 #87、DeepSeek 默认关闭思考 #88）；v0.5.0（#82）为 M3c 收尾；M0–M3c、i18n、冒烟 e2e 全部完成；**M3c 已完成**：方案 `docs/plans/m3c.md` 已批准（6 个 PR），PR1「指令台本体」（#70）、PR2「设置入口与快捷键显示」（#71）、PR6「灵岛 ⌘ 入口与铰链位置」（#74）、PR3「快速翻译框」（#77）、PR4「翻译一个区域」（#78）、PR5「不翻译一个区域」（#79）已合入 `main`，M3c 六个 PR 全部完成（实施记录见方案「PR1 实施记录」至「PR5 实施记录」）。
- Gemini 架构审查已核实并裁决（`docs/reviews/2026-11-24-gemini-review-verification.md`，执行清单在第 6 节、用户决定在第 7 节）：唯一的 P2 真 bug「LLM 思维链（`<think>`）未剥离」已修（#75）；渲染三项小修（等帧空窗守卫、重扫不再重新分段、首屏不等防抖）在 #76 完成。
- 下一步：**M4 已完成并随 v0.7.0 发布；M3e 本地引擎已完成（用户 2026-12-20 批准最小版本，方案 `docs/plans/m3e-local-engine.md`，实测 `docs/reviews/2026-12-20-m3e-local-engine-spike.md`）：PR0 引擎特征表（#112）、高保真原型（用户已确认）、PR1 本地引擎与语言包设置（#114）、PR2 失败时一键切换（#116）→ 全量审查批次 A 的 PR 1（#117）与 PR 2（#118）已完成；再往后见第 4 节**。「内置更多常用 LLM 提供商」不急。内置默认模型已换成 `gpt-6-luna` 与 `deepseek-flash`（#109，旧模型已被官方停用；`deepseek-flash` 已由用户用真实密钥连通，`gpt-6-luna` 的译文质量待验，见 `docs/plans/m4a-thinking-extra.md` 末节）；README 的 12 张截图已随 v0.8.0 重拍。M4 的真机验收已于 2026-12-07 由 Codex（computer use）与 Claude（LCU 真实键鼠复测）跑完可自动化的部分（记录 `docs/reviews/2026-12-07-m4-acceptance-codex.md`）：37 条中通过 24、不通过 2、无法验证 11。不通过的两条：E1-2 Slate、Draft.js 上「⌘Z 也能撤销」提示不成立，已由 #105 修正（只能用「还原」，见 `docs/known-issues.md` 第 9 节第 7 条）；C-5「划词卡片保持分行」是验收预期与 M3a 设计冲突（取文时连续空白合并为一个空格），不是缺陷。Lexical、ProseMirror、Quill 1/2 写回与撤销正常；macOS 真实按键 `⌃⇧I` 可用。**仍待用户手验**：Windows Excel 导入导出（M4-D 第 1–3 条）、Windows/Linux 快捷键 `Alt+Shift+Y`、右键「译屿 ›」子菜单内容、拼音输入法组合中按快捷键、VoiceOver、找人试用（M4-F 第 8 条）、OpenAI 官方密钥与 Gemini 的思考档位（M4-A）。M4-F「首次安装引导」（#102，方案与实施记录 `docs/plans/m4f-onboarding.md`）随本文提交：`onInstalled` 的 reason 为 `install` 时后台 `tabs.create(options.html?welcome)`（查询串而非 hash：`openOptionsPage()` 会复用任何 hash 的已开 options 标签，用 hash 时「打开设置」会回到欢迎页），更新不打开，不加「已引导」持久标志；设置页 `App` 认 `location.search === '?welcome'`（不进 `Page` 联合与侧栏，在所有 hooks 之后提前渲染 `Welcome.tsx`）；欢迎页选目标语言（示例跟随配置里已保存的目标语言，写入存储后才重译），示例经 `provider.test` 固定发 `{ engine: 'google', baseURL: '', model: '' }` 加新的可选 `sample`（后台校验非空字符串、≤ 300 字符；示例原文在 `welcome-sample.ts`），递增序号只采用最新结果，失败显示原因 +「重试」、不自动重试；三条快捷键原样显示 `commands.getAll()` 的值，空时给「未设置 · 去设置快捷键」；`action.getUserSettings()` 与 `onUserSettingsChanged` 决定「固定到工具栏」提示；「开始使用」走 `tabs.getCurrent` + `tabs.remove`（e2e 已验证无需 `tabs` 权限），「更多设置」`location.replace('options.html#general')`（整页重新加载、去掉查询串）。manifest 未改。e2e harness 每次启动都要处理这页（第 5 节）。待用户按方案「真机验收」8 条验收（第 6 条「欢迎页开着时点『打开设置』另开设置页」e2e 已锁住，真机再看一眼）。M4-E2「润色」（#101，方案与实施记录 `docs/plans/m4e2-polish.md`）已合并：输入框右键新增「润色此输入框」（`polish-input`，只有菜单项、没有命令与快捷键；两个 `editable` 项让 Chrome 把扩展的菜单项收进一个子菜单，子菜单标题未经真机验证），后台发 `input.polish`，`input-runtime` 的会话带 `mode: 'translate' | 'polish'`，写回、作废、还原、气泡全部沿用 E1；`TranslateRequest.task: 'polish'` 必须同时带 `stream` 与 `noCache`，后台跳过同语言检测、术语与风格，用独立的 `buildPolishPrompt`（`POLISH_PROMPT_VERSION = 1`，text 格式，不进缓存键），再剥掉 `Polished:` / `润色后：` 一类前缀；Google（`mt`）抛 `config/polish-needs-ai`，内容侧在发请求前就判断 `engine === 'google'`，两条路都显示「润色需要 AI 服务」+「去设置」（`options.open` 新增可选 `{ page: 'services' }`，后台 `tabs.create(options.html#services)`，每次新标签）；写回前另查结果是否换了文字系统（`src/content/input/script.ts`，中日韩 ↔ 其他，字母 ≥ 4 才判）；同时收紧输入框判定（去掉 `email`/`url`/`tel`，排除 `one-time-code`、`cc-*`、`inputmode=numeric`，提示改为「不处理密码、验证码等输入框」）。待用户按方案「真机验收」5 条验收，重点看常用模型是否保持原文语言（最脆弱的假设）与右键子菜单的样子。M4-E1「输入翻译」（#100，方案与实施记录 `docs/plans/m4e1-input-translate.md`）已合并：新按需模块 `input-runtime.js`（常驻层只加一个 loader 和 `input.translate` 路由）；入口为快捷键 macOS `⌃⇧I`、Windows/Linux `Alt+Shift+Y`（Chrome 已占用 `Alt+Shift+I` 与 `Ctrl+Shift+I`）与右键菜单「翻译此输入框」（`editable`）；整框译成「输入翻译目标语言」（`language.inputTarget`，默认 `en`，未升 `schemaVersion`）并替换原文，先 `execCommand('insertText')`、再原生 setter 或合成 `beforeinput`，每步读回按「成功 / 没生效 / 变了但不对就停手」判定；`TranslateRequest.noCache` 跳过缓存读写与 touch、键加请求独有后缀、Google GET 加 `no-store`；气泡挂在输入框下沿（宿主是 `div[data-et]`，属于既有 DOM 约定，`h.shadow('div[data-et]', …)` 可读）。待用户按方案「真机验收」8 条验收，重点看 Lexical / ProseMirror 等编辑器是否接受 `insertText`（最脆弱的假设）。M4-D「术语导入导出」（#99，方案与实施记录 `docs/plans/m4d-glossary-transfer.md`）已合并：术语库页标题行加「导入」「导出 ▾」和筛选框；导入 CSV / TSV / JSON，先预览（新增 / 覆盖 / 不变 / 无效）再由后台一次写入（`glossary.change` 新增 `{ type: 'import', base, entries }`，`base` 不一致即 `config/glossary-stale`，设置页自动重新预览）；导出 CSV（BOM、CRLF、防公式）或 JSON，只含四个字段；待用户按方案「真机验收」6 条验收（重点：Windows Excel 的 GB18030 CSV 与「Unicode 文本」）。M4-C「术语库与专有名词保护」（#95，方案与实施记录 `docs/plans/m4c-glossary.md`）已合并，设置页按 Design 原型重做（#97）、三个对话框共用 DialogShell（#98）亦已合并：设置页「术语库」页（`#glossary`），最多 500 条，译文留空即保持原样；AI 引擎把本组命中术语写进 user 消息，Google 用 HTML 模式的 `translate="no"` span 保护原词、本地回填，标记丢失时退回无术语翻译；无命中段落的请求与缓存键逐字不变；待用户按方案「真机验收」6 条验收，重点看 Google 线上是否稳定保留 span（最脆弱的假设）。M4-B「翻译风格」（#93，方案与实施记录 `docs/plans/m4b-styles.md`）已合并：5 个预设（通用 / 技术文档 / 学术论文 / 口语化 / 文学意译）与最多 10 个自定义风格（名称 + 风格说明），设置页独立的「翻译风格」页（`#styles`）；通用风格提示词与缓存键逐字不变；待用户用任一 AI 引擎密钥按方案「真机验收」4 条验收，重点看「文学意译」是否仍逐段出现。M4-A「思考与额外参数」（#92，方案 `docs/plans/m4a-thinking-extra.md`）已合并：OpenAI、Gemini 按官方文档的规则表默认最低思考并加开关，自定义服务与内置 OpenAI 可填「额外请求参数（JSON）」；待用户用 OpenAI / Gemini 密钥真机验收（含 Gemini `MINIMAL`/`LOW` 大小写）。M4 总方案 `docs/plans/m4.md` 第 2 稿已获批（2026-11-26，5 项决定全部按建议）：拆为 A 思考与额外参数 → B 专家风格（含翻译选项地基）→ C 术语库与专有名词保护 → D 术语导入导出 → E1 输入翻译 → E2 润色，F 首次安装引导可随时插入；不做划词卡片多引擎对比、三连空格、页面上下文进提示词；输入翻译快捷键 macOS `⌃⇧I`、Windows/Linux 原定冲突则不设默认键，E1 实施时发现 Chrome 不允许，改为 `Alt+Shift+Y`；新增「输入翻译目标语言」（默认 English）；自定义风格只开放「名称 + 风格说明」。用户 2026-11-26 提出：M4 之后评估内置更多常用 LLM 提供商（不急）。原计划：体验债小批可选项（Shadow DOM 测量、浮层协调器、边扫边注册）可随时插入。M4 需一并纳入：OpenAI、Gemini 的「不思考或最低思考」规则（先核对官方文档）与自定义服务的「额外请求参数（JSON）」（用户 2026-11-25 同意分层方案）；`TranslateOptions` 已随 M4-B 落地，引擎是否吃风格、术语按现有的 `adapter.kind`（`llm` / `mt`）区分，为延后的 M3e 本地引擎留路（M4-B 方案「与总方案的偏差」）。**M3e 延后到 M4 之后**（用户 2026-11-25 决定，理由与开工前实测问题见 `docs/known-issues.md` 第 6 节）。AI 逐段显示（#83）、撤回重译（#87）、DeepSeek 思考开关（#88）已于 2026-11-25 真机验收通过并随 v0.6.0 发布。M3c 六个 PR 的真机验收已全部通过（2026-11-24；PR1/PR2 的补丁为 #72，PR6 验收发现的「指令台开着时切换停靠位置错位」由 #80 修复）。未验证：Windows/Linux 上 Alt+Shift+K 与 accesskey 冲突。

## 1. 目标与范围
- 目标：做近乎原生、少打扰的沉浸式双语阅读（界面方向「隐中生岛」+ 琥珀主题，见 `docs/plans/ui-isle-direction.md`）；差异化针对竞品痛点：免费额度不透明与订阅弹窗打扰、大页面卡顿、排版错乱与悬停结果消失、429 只能手动换引擎、每页默认浮球。**从 M2 起每个批次的方案都要有「差异化」一节**。
- 完成标准：路线图 M0–M6 做完整全部翻译能力（M1 + M2 已构成 MVP），M7 可选打磨，M8 视情况再定账户。版本号保持 0.x，功能和接口稳定后再出 1.0；每完成一批，Agent 要主动评估离发版还差什么，接近时提醒用户。
- 明确不做：账户、登录、订阅/会员、短码、Coco 等依赖账户的服务端接口（只保留 `AuthState` 恒匿名、`getTier()` 全放行、provider 注册表 3 个扩展点）；网页正文的文章模式；不常驻悬浮球；不兼容其他翻译扩展的私有类名。

## 2. 当前状态
- 当前分支：`main`，没有进行中的开发分支。最近完成：批次 D 的 PR 3，小点、卡片和选择框跟上页面变化，朗读可用性会重查（#134）；PR 2，灵岛该收起时收起、被网页删掉能回来、失败有播报和叹号（#133）；PR 1，浮层在网页的对话框、弹出层里看得见、点得到，操作不外漏（#132，方案 [`docs/plans/batch-d-overlays.md`](docs/plans/batch-d-overlays.md)）。之前完成的：代码托管网站的文件名、目录名、提交编号，以及 GitHub 的用户名、代码改动行不再翻译（#131，方案 [`docs/plans/repo-file-names.md`](docs/plans/repo-file-names.md)）。批次 B（#125、#126，方案 [`docs/plans/batch-b-fixes.md`](docs/plans/batch-b-fixes.md)）与隐藏跳转链接、角标的修复（#128，方案 [`docs/plans/out-of-flow-text.md`](docs/plans/out-of-flow-text.md)）都已合并。
- `main` 已合入的内容（M3c 全部 PR #70–#79、验收补丁 #80、设置页入口 #81、发版 #82、小批 PR① #83、PR② #87、依赖升级 #84–#86、DeepSeek 思考开关 #88、发版 v0.6.0 #89、路线图 #90、M4 总方案 #91、M4-A #92、M4-B #93、M4-C #95、文案修正 #96、设置页重做 #97、对话框统一 #98、M4-D #99、M4-E1 #100、M4-E2 #101、M4-F #102、发版 v0.7.0 #103、依赖升级 #104、输入撤销提示修正 #105、验收结论同步 #106、依赖升级 #107–#108、默认模型更换 #109、palette e2e 用例修正 #110、体积预算分级 #111、M3e PR0 引擎特征表 #112、全量审查文档 #113、M3e PR1 本地引擎 #114、YouTube 字幕实测文档 #115、M3e PR2 一键切换 #116、批次 A 的 PR 1 #117、PR 2 #118、字幕 PR 1 #119、PR 2 #120、浮层宿主修复 #121、字幕 PR 3 #122、小修 #123、#124、批次 B 的 PR 1 #125、PR 2 #126、M4 验收记录 #127、脱离文档流修复 #128、发版 v0.8.0 #130、依赖升级 #129、代码托管网站的名字与代码行 #131）。
- 未提交改动：无。`npx biome ci .` 有 7 条原有 CSS 警告。
- 无关的未跟踪文件，不要一起提交：`.playwright-mcp/`。
- 验证状态：截至 `fix/overlay-position`，`npm run check` 的各项通过，单测 3492 个（124 个文件）；本机 e2e 184 通过 2 跳过（含 `tests/e2e/isle.e2e.test.ts` 的 3 个灵岛用例；含 `tests/e2e/layers.e2e.test.ts` 的 14 个浮层层级用例，**网页元素全屏时的划词还没在真实 Chrome 试过**；含 `tests/e2e/repo-names.e2e.test.ts` 的 1 个文件列表用例；含 `tests/e2e/out-of-flow.e2e.test.ts` 的 6 个脱离文档流用例；含 `tests/e2e/dynamic.e2e.test.ts` 的 7 个动态页面用例；含 `tests/e2e/hosts.e2e.test.ts` 的 4 个浮层宿主用例；含 `tests/e2e/captions.e2e.test.ts` 的 13 个字幕用例，用仿照 YouTube 的页面，**真实 YouTube 上的上传字幕与自动字幕（英语、日语）、拖进度、换视频、播放器按钮已在用户的日常 Chrome 试过；广告没有碰到，断网恢复用户决定先不测**；含 `tests/e2e/local.e2e.test.ts` 的 5 个本地引擎用例，用假的 `Translator`；**真实语言包下载与整页翻译已由用户在日常 Chrome 手验通过**，含 `tests/e2e/welcome.e2e.test.ts` 的 7 个欢迎页用例，含 `tests/e2e/polish.e2e.test.ts` 的 4 个润色用例与 `tests/e2e/input.e2e.test.ts` 的 10 个输入翻译用例；含 OpenAI 模拟服务下的 M4-A/B 用例与 `tests/e2e/glossary.e2e.test.ts` 的 5 个术语库用例，含 M4-D 导入导出；e2e 浏览器全局拒绝下载）；CI 必过：**check、dependency-review、analyze、e2e**（`main protection` 规则集：禁强推、禁删除、必须走 PR；需要强推时先临时停用规则集）。
- 体积预算：上限、余量与规则以 `scripts/check-size.mjs` 为准（`npm run check:size` 输出余量），本文不再记数字。2026-12-20 用户批准分级：content（注入每个网页）维持 8 KB、从严；四个按需模块与 background 各留约 15%–20% 余量，上限以内不报批、不记账，取代此前「逐项报批」的做法，M3e 新增 provider 也不再单独报批。
- 已发布版本：v0.2.0（#53）、v0.3.0（#60）、v0.4.0（#68）、v0.5.0（#82）、v0.6.0（#89）、v0.7.0（#103）、v0.8.0（#130），仅 GitHub Release，暂不上架应用商店；打 `v*` 标签由 `.github/workflows/release.yml` 发布，**打 tag 前先问用户**。
- 路线图：**M3c 已完成并随 v0.5.0 发布（方案 `docs/plans/m3c.md`）→ 体验债小批必做项已随 v0.6.0 发布（可选项待定）→ M4（术语库、`TranslateOptions`、专有名词保护；已完成并随 v0.7.0 发布）→ M3e Chrome 内置本地引擎（最小版本，已完成，方案 `docs/plans/m3e-local-engine.md`）→ M5（YouTube 双语字幕已完成，两者随 v0.8.0 发布；生词本与词典态未做）→ M6 → M7 → M8**。小批（用户 2026-11-24 同意，见核实文档第 6、7 节）：必做「LLM 批量逐段提交 + 增量解析」（新增 provider 的前置，已完成，先用 think 写方案过审，两条硬约束：顺序前缀规则、缓存延后写）；可选 Shadow DOM 测量 spike、浮层协调器重构（PR5 合并后）、边扫边注册。批次细节与验收见 `docs/reviews/2026-11-13-final-plan.md`。M3d 已完成（用户决定的拆分见 `docs/plans/m3d.md`），M3b 已完成并含从 M3d 移入的装饰符号剥离、版面安全，手动「不翻译此区域」已移到 M3c。

## 3. 已定决策
- 优先级：先做完整翻译能力（M0–M6），可选打磨放 M7，账户放 M8 —— 用户 2026-11-13 拍板。
- 文章精翻必做，基于用户自配 AI 供应商（BYOK），范围仅限字幕；分块句数与 token 双上限（约 50 句 / 约 800 token），块并发 2，失败块降级逐句 —— 不依赖账户。
- 默认引擎 Google 非官方端点（零配置），设置里一键切 BYOK；默认引擎失败时**不自动**降级本地引擎，只在错误提示里给一键切换 —— 避免静默改变翻译来源。
- 内容脚本用 `<all_urls>` 静态注入，但常驻首屏脚本极小，其余是按需模块 `page-runtime.js`、`selection-runtime.js`、`palette-runtime.js`（动态 URL 的 WAR，最低 Chrome 130）—— 后台注入需要全部网站权限，被否决（见 `docs/plans/m2b-lazy-runtime-and-isle.md` 附录 A）。
- 按需模块硬约束：单文件、零 import；跨包只共享类型和无副作用常量；灵岛等 UI 里禁止出现任何扩展地址（图片、CSS `url()`、字体），否则网页能截获动态地址。
- 默认快捷键不用 Option 组合，改用 `Ctrl+Shift+字母`（macOS 为 manifest 中的 `MacCtrl+Shift+…`）—— macOS 上 `⌥X` 会输出字符，影响德语、北欧语言输入。Chrome 最多允许 4 个 `suggested_key`，M4-E1 的 `translate-input` 已用掉最后一个名额：E2、F 及之后的新命令不能再设默认快捷键（只能让用户在 `chrome://extensions/shortcuts` 自己绑）。**硬规则：`suggested_key` 必须带非空 `default`**：只写某个平台时，Chrome 在其他平台拒绝加载整个扩展（M4-E1 的 CI 发现，check-build 已断言）。
- 内容脚本防串写：维护当前有效 reqId 集合或本地 epoch，只接受当前会话的结果。
- lint/format 用 Biome 2；字幕阅读面板用页内 Shadow DOM，不用 `chrome.sidePanel`；生词本放 M5，与术语库共用存储与导出；截图分享只做简化版放 M7。
- 词典态推迟到 M5；朗读用 `speechSynthesis`；M3 顺序 M3a → M3d → M3b → M3c → M3e（用户 2026-11-16 拍板）；2026-11-25 用户决定 M3e 延后到 M4 之后：本地引擎是 Google 免费端点失效时的兜底，实际使用频率低、体验摩擦大（模型下载、用户手势、仅桌面），先做对日常翻译质量更直接的 M4。
- 界面语言跟随浏览器，支持 en / zh_CN / zh_TW（zh_HK 与繁体 README 不做）；名称「译屿 / Islet Translate」（查重已做），仓库 `jiangding01/islet-translate`，IndexedDB 库名等内部标识已随改名更新。
- 范围外的新增功能、配置项、开关或用户可见文案，先问用户要不要加；新增配置字段在 `schema.ts`、`defaults.ts` 追加并给默认值，只有破坏性变更才升 `schemaVersion` 并写迁移。
- 对外 DOM 约定见 `docs/dom-contract.md`（`et-tr`、`lang`、`data-et-*`），改动须在 CHANGELOG 标「DOM 约定变更」。
- 「仅看译文」、翻译占位符、标签保护等实现细节以各 `docs/plans/*.md` 为准，这里不重复。

## 4. 待办
1. **YouTube 字幕**（方案 [`docs/plans/m5-youtube-captions.md`](docs/plans/m5-youtube-captions.md)，用户 2026-12-22 批准）：PR 1 上传字幕的双语显示与设置开关（#119）、PR 2 播放器里的开关按钮（#120）、PR 3 自动字幕（#122）已完成；之后又补了几处断句与去重的小修（#123、#124，见方案末尾几节）。真实 YouTube 手验（2026-12-22）：上传的字幕、自动字幕（英语、日语）、拖进度、换视频、后退、播放器按钮正常。没验到：遇到广告、YouTube「自动翻译」的字幕、断网恢复（用户决定先不测）；用户 2026-12-23 批准带着这几项发 v0.8.0，之后遇到再补。
   - 实测依据：`docs/reviews/2026-12-22-m5-youtube-captions-spike.md`（重点是「真实扩展验证」）。
   - YouTube 不给自动化浏览器返回字幕正文，正文只能由用户在日常 Chrome 里手验，步骤见方案「验证」。
2. 体验债小批（核实文档第 6 节执行清单 #5–#8）：必做项 PR①「AI 批量逐段提交」已完成（#83；规则：顺序前缀才提前提交，只缓存经过整批校验的结果）；PR②「长度对照拦截 + 撤回重译」已完成（#87；整批校验失败时发撤回帧，页面撤下并重排，被撤回的段单段成批且永不撤回；不改提示词）；可选 `chore/shadow-dom-survey`（两个常用站待用户指定）、`refactor/overlay-coordinator`、`perf/scan-streaming-register`（带大页面 e2e 与「每段只发一次」断言）。
3. **全量审查的批次 A**（`docs/reviews/2026-12-20-full-code-review.md` 第 3 节，用户 2026-12-20 定在 M3e 之后先做；方案 `docs/plans/batch-a-fixes.md`）：PR 1（A1，#117）与 PR 2（A2 密钥保存、A4 密码框、A5 Gemini 截断，#118）已完成；A6 不做（Chrome 不允许）；A3 单独出方案，动手前需要用户先放开对 `src/lib/translate/secrets.ts` 的读取规则。其余批次与 M5 的先后待用户定。M3e 已完成，实测用的 Chrome 配置目录待删（先看内容、经用户确认）。内置更多常用 LLM 提供商（用户 2026-11-26 提出）不急。
   - **批次 B**（整页翻译的正确性，方案 `docs/plans/batch-b-fixes.md`，用户 2026-12-22 批准）：PR 1 显示（B3、B4、B6、B7、B8、B10，#125）已完成；PR 2 动态页面（B1、B2、B5、B9，#126）已完成。真实网站手验已通过（2026-12-22：Turbo 官网换页与后退、弹窗、折叠、轮播，GitHub、维基百科、NASA 的「仅看译文」与显示原文）。**批次 D**（页内浮层，方案 `docs/plans/batch-d-overlays.md`，用户 2026-12-23 批准，文案可加）：PR 1 浮层放对地方、操作不外漏（D1、D4、D8、D10，#132）已完成；PR 2 灵岛（D3、D7、D9、D16，#133）已完成；PR 3 位置与朗读（D5、D11、D13、D14，#134）已完成，批次 D 只剩 D12；D12 先要在日常 Chrome 里用在线语音确认，D15 不做。其余批次（C、E、F）的先后由用户定；手验时另发现的「GitHub 文件名、目录名会被翻译」已修（#131，方案 `docs/plans/repo-file-names.md`）。
4. 单行标题也能翻译（文章列表、目录等被网站锁成单行的标题，用户 2026-12-20 提出）：见 [`docs/known-issues.md`](docs/known-issues.md) 第 5 节，需单独出方案，顺序未定。
5. 仍有效的已知限制与后续项（按住 Ctrl 手势、冷却计时、流式思维链缺口、观察项等）见 [`docs/known-issues.md`](docs/known-issues.md)，动到相关代码前先读。

## 5. 坑与注意事项
- **改 content（常驻引导层、监听、按需模块的 loader）前先评估体积**：上限 8 KB、余约 0.14 KB，超了先瘦身，或改成按需、按站点加载，仍不行才请用户批准，一次提到整数 KB。其余包在上限以内随意用，超限时请用户批准一次，按实测加约 15% 定新上限。popup 超过 90 KB 先评估 Preact。
- **验证 manifest 权限与授权流程只能用生产构建**（`npm run build`）：WXT 开发构建会给 manifest 加 `http(s)://*/*`，Chrome 会提示可选权限多余。
- **改了 `src/locales` 后必须在 `chrome://extensions` 点「重新加载」**：Chrome 只在加载或重载扩展时读 `_locales`，页面 JS 却每次读最新文件，否则出现 `[i18n] Message not found`；验收前清空扩展错误页。i18n 中文硬编码按哈希基线只减不增（`scripts/i18n-baseline.json`，`npm run check:i18n`），规则见 `docs/plans/i18n.md` 第 4 节。
- 本地 Ollama 默认拒绝扩展来源（403）：需设置 `OLLAMA_ORIGINS`，并从菜单栏彻底退出 Ollama 再打开（已实测，README 有说明）。
- Port 的调用方切换会话前必须先 `cancelAll()`；写操作保持幂等（`call()` 把所有发送失败归为「后台不可达」，可能实际已写入）。SW 被回收后在途请求丢失，由内容脚本重连并重发。
- 同一地址上的多个自定义服务共享限流冷却（有意为之）；Google 备用接口吞 429 是有意为之。
- **新增浮层的宿主**：用自定义元素名（`et-…`）时必须经 `src/content/host.ts` 的 `createHost` 创建，不能直接 `createElement` 再 `attachShadow`，否则网页抢注这个名字就能拿到 closed 根（`host.test.ts` 会扫描源码）；样式表在它返回之后设置。用普通 `div` 时，宿主样式第一项写 `all: initial`，并单独写 `direction`、`unicode-bidi`，挡住网页对 `div` 的规则。原因与残余风险见 `docs/plans/ui-host-shadow-leak.md`。要盖在网页之上的浮层，宿主用 `src/content/layer.ts`：样式用 `HOST_STYLE` 与 `HOST_CSS`，每次显示时 `raise(host, layerParent(doc, 选区或输入框))`，不要自己 `append` 到 `<html>`（会被对话框、全屏盖住；移动节点还会让 `popover` 关闭）；shadow root 上调 `keepPresses`；用 `isSeen` 判断还看不看得见，不要只看 `isConnected`。
- 防探测：`check:build` 只对 WAR 里的按需模块断言不读 `runtime.id`、不含 `getURL` 和扩展地址；常驻内容脚本另有 `alive()`（读 `browser.runtime?.id` 判断失联）的既有用法，不受这条断言约束。常驻脚本不得含 `getMessage`（check:build 断言）；按需模块失联靠 `i18n.getUILanguage` 判断并 halt。
- YouTube 字幕：`youtube-bridge.content.ts` 跑在网页环境，不能用 `chrome`、`console` 和任何扩展地址（check-build 断言），构建时加 `sourceURL`；字幕层宿主是普通 `div`，新增浮层的写法见上文「新增浮层的宿主」。
- 依赖：TypeScript 已升到 6.0.3，Dependabot 已忽略 TS 7，将来单独升时要改 `src/entrypoints/options/providers.ts:37` 的 Uint8Array 类型。依赖审计硬拦截由 `scripts/check-audit.mjs` 执行，`scripts/audit-allowlist.json` 按公告 ID 限期豁免（当前有 `domutils` 的 GHSA-42h4-gpjh-8xhf、GHSA-67qx-9g9r-35qr，2027-01-22 到期；只在构建时用到，不进扩展包，等 `linkedom` 换用 `domutils` 4.1 以上后移除）。
- 分段边界只看计算样式（`src/content/dom-rules.ts` 的 `isInlineElement`）；脱离文档流元素按标签判断；flex/grid 子元素各自成单元。
- Chrome 本地翻译（`src/lib/translate/providers/chrome-local.ts`、`src/lib/local-translator.ts`）：**后台调用 `Translator.create()` 会不经点击直接下载**，所以取实例前必须先查 `availability()`，不是 `available` 绝不创建；设置页的 `create()` 必须在点击事件里、任何 `await` 之前调用，否则丢失用户激活。它没有 `fetch`，调度器的超时与中止只能靠适配器自己和 `ctx.signal` 竞速，漏掉会占住与 Google 共用的槽位。就绪与否以后台看到的为准。e2e 在后台与设置页各注入一份假的 `Translator`（`tests/e2e/local.e2e.test.ts`），适配器会复用实例，换假数据时要改同一个对象。
- 新增内置引擎时先在 `src/lib/config/engine-fields.ts` 的特征表加一行，再按编译报错补适配器、名称、图标与缩写，并在 `src/lib/translate/engines.test.ts` 加一行；思考开关（`THINKING_PATHS`、`thinking-rules.ts`）、密钥申请链接（`KEY_LINKS`）、`cooldownKeyFor` 与输入框润色的提前提示不会报错，要自己核对；固定端点还要加进 `BUILTIN_ORIGINS` 与 manifest（其余 M1 架构审查遗留见 known-issues 第 5 节）。
- 输入翻译与润色共用一个会话（`src/content/input/session.ts` 的 `mode`）：改作废、还原、写回规则时两种模式一起受影响；接连触发的规则见 `docs/plans/m4e2-polish.md` 第 5 节（同模式 = 取消；异模式等结果时取消并重开，写回中只取消）。`errorText` 总有回退文案（后台原因或通用的「操作失败，请重试。」），失败气泡直接用它，没有「翻译失败」「润色失败」这类文案。
- **e2e 每次启动都会多开欢迎页**（M4-F：`--load-extension` 全新配置首次加载的 reason 就是 `install`），harness 已处理：`launch()` 按 URL 找到 `options.html?welcome`（等不到就报错并列出所有页面 URL，多半是该平台首次加载的 reason 不是 `install`）、把它的 targetId 记进 `closing`（之后它的 CDP 失败与日志不算错误）再关掉，等到 `tabs.query` 只剩 1 个，再用 `Target.getTargets` 选 `about:blank` 那页作测试页；结尾只清 `google.samples`、不清错误（启动期错误照样让 `assertNoErrors` 失败）；示例请求可能在 Fetch 拦截之前发出、约 1 秒后重试才到模拟服务，所以 Google 模拟服务按 `welcome-sample.ts` 的两段原文把它记进 `google.samples`（`mockSample` 应答，不走用例的 handler），不计入 `count`、`texts`、`targets`。要测欢迎页用 `launch({ keepWelcome: true })`（拦截就绪后重载过一次）。改示例原文时 harness 自动跟着变；新增别的启动期请求要同样处理。
- 子代理汇报要核实：验收先看 `git status` / `git diff`，曾有子代理谎报已加用例；检查命令里不要夹带改工作区的 git 命令（如 `git stash`）。
- 与其他翻译扩展同时开启（如 coco-translate）会重复翻译，不做兼容；用户可把「按住翻译段落」键改成 Alt 或关闭。

## 6. 文件与文档地图
| 文档 | 地位 | 用法 |
| --- | --- | --- |
| `HANDOFF.md`（本文） | 最高优先：现状、已拍板决策、下一步 | 开工前必读 |
| `docs/reviews/2026-11-13-final-plan.md` | 权威技术方案：架构、选型、目录、核心接口、M0–M8 与验收、风险 | 实施依据 |
| `docs/reviews/2026-11-13-ui-ux-design.md` | 权威 UI/UX 规范（被取代的章节已在文件头标注）；方向补充见 `docs/plans/ui-isle-direction.md`，原型 https://claude.ai/artifact/GJTgsP7SFHmhP6M2SczwTp | 所有 UI 的依据 |
| `docs/plans/*.md` | 各批次方案与实施记录（每个 PR 一份，含已知限制） | 动某模块前读对应方案 |
| `docs/design/00–15`、`reference/*.json` | 旧方案，降级为功能参考；架构、协议、配置写法冲突时不采用 | 实现某功能时查行为细节 |
| `docs/reviews/*.md` | 评审与核实记录（Codex、FluentRead 调研、UX 分诊等） | 需要取舍理由时读 |
| `docs/reviews/2026-11-24-gemini-review-verification.md` | Gemini 架构审查的核实、裁决、执行清单与用户决定（小批、Preact、Shadow DOM 门槛） | 排 v0.5.0 后的工作、动 LLM 批量或扫描渲染前读 |
| `docs/reviews/2026-12-20-full-code-review.md` | 全量代码审查（2026-12-20）：51 条问题按 A–E 五个修复批次加 F 结构性优化排好，修到哪一条看「状态」列，其余由用户另行安排 | 排修复批次、动到表中所列文件前读；修掉一条就在「状态」列写 PR 号 |
| `docs/reviews/2026-12-20-greenfield-design-and-roadmap.md` | 从头设计的取舍与迭代路线，**参考意见、未拍板**；第 5 节列出建议并入现行路线的项 | 排 M5 及之后的路线、评估重构时读 |
| `docs/reviews/2026-12-22-m5-youtube-captions-spike.md` | YouTube 字幕获取实测：直接请求为空，要借播放器的令牌；CC 开着时换视频会自动请求；附沉浸式翻译的做法对照；真实扩展已验证可行，请求不一定带令牌；末节「建议」**未拍板** | 做 M5 字幕前读 |
| `docs/history.md` / `docs/known-issues.md` | 历史归档（进度日志、各批次记录）/ 仍有效的已知限制与后续项 | 查历史、查遗留 |
| `docs/dom-contract.md` | 对外 DOM 约定 | 改渲染结构前读 |
| `README.md` / `README.zh-CN.md` | 英文（默认）/ 中文 README | 功能或结构变化后两份同步；截图用 `scripts/screenshots/shoot.mjs` 重拍 |
| `CHANGELOG.md` | 功能迭代记录 | 每个用户可感知的改动在「未发布」下追加 |
| `DESIGN.md` | 已过时的骨架期规范 | 不要依据它 |

目录要点：`src/lib/translate/`（provider、调度器、缓存、密钥、服务、Port `et-translate`）、`src/lib/glossary/`（术语库：类型、后台仓库与匹配，设置页读取）、`src/content/`（常驻引导 `bootstrap.ts`、整页会话、渲染、灵岛 `isle/`、划词 `selection/`、按住手势 `hold/`、浮层宿主 `host.ts`）、`src/entrypoints/`（background、content、popup、options）、`src/lib/phonetic/` 与 `public/dict/`（音标）、`src/locales/`（en、zh_CN、zh_TW）、`scripts/`（check-size、check-i18n、check-contrast、check-audit、check-build、build-icons、screenshots）、`tests/e2e`（零依赖 CDP 驱动 + Vitest，方案 `docs/plans/e2e-smoke.md`）。

## 7. 验证方式与协作约定
```bash
npm run check          # 提交前必须完整跑一遍：lint、typecheck、单测、i18n、对比度、build 与体积；不要拆开挑着跑
npm run test:e2e       # Chrome for Testing 冒烟 e2e（也在 CI 里，必过）
npm run dev | build | lint | format | typecheck | test | zip
```
- 全程用**简体中文**；React + TS，不用 class，优先具名 import；写代码前先描述方案等批准（改动很小且意图明确、或用户说「直接改」除外）；大批量阅读与实现交给子代理，主会话只做澄清、拆解、分发、验收。
- 提交约定（用户 2026-12-22 更新，原「长期授权」作废）：文档已更新、check 审查通过后，**先汇报，用户批准后才能提交、推送、开 PR**；**合并始终由用户手动完成**，Agent 不合并、不开 auto-merge；打 tag、发版前先问用户。commit message 用简体中文多行（做了什么 / 如何验证 / 出问题如何回滚）。
- 进度记录：写进 `CHANGELOG.md` 和 `docs/history.md`；本文只改写状态，不追加流水。
- 开发流程（每个批次都按此循环）：① `think` skill 写方案，参考 `docs/plans/` 既有方案与本地 FluentRead → ② 独立审查方案，有问题修改后再审，直到没有问题 → 汇报，用户确认后才实现→ ③ 在 `feat/` 或 `fix/` 分支实现并写测试（先红后绿；线上 Bug 补回归用例）→ ④ `check` skill 审查，有问题修复后再审，直到无阻断问题（最多 3 轮）→ ⑤ 同步文档，**写成终态**（不写「待合并」，开 PR 后补 PR 号；发版除外）→ ⑥ 汇报，等用户批准 → ⑦ 提交、推送、开 PR → ⑧ CI 通过后用户合并 → ⑨ 用户说已合并后切回 `main` 拉取，清理已合并分支、worktree 与临时文件，等用户安排下一个任务。
- 修同一问题两次仍不好：加日志看真实数据；三次仍不好：停下写摘要，建议开新会话。

## 8. 溯源
- 会话记录：`/Users/jiangding/.claude/projects/-Users-jiangding-islet-translate/4b88f789-47e8-47e4-9f8a-59c885237db9.jsonl`（2026-11-23 精简本文并起草 M3c 方案的会话；现状以本文和 git 为准）。
- 字幕实测会话（2026-12-22）：`/Users/jiangding/.claude/projects/-Users-jiangding/924c78b2-946c-40f3-bb6e-18e885514ee7.jsonl`，桌面端 ID `local_d4f2a482-9e61-42bc-a75e-77a0c975759b`；结论都已写进文档，一般不用回看。
- 详细历史：[`docs/history.md`](docs/history.md)（原进度日志与各批次记录）、[`docs/known-issues.md`](docs/known-issues.md)、`CHANGELOG.md`、`git log`；各 PR 的方案与实施记录见 `docs/plans/`，评审记录见 `docs/reviews/`。
