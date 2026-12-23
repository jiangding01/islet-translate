# 全量代码审查：问题清单与修复批次（2026-12-20）

> 范围：`main` 在 `4ebea5d`（v0.7.0 之后，已合入 #112）时 `src/` 下全部非测试源码，约 2.2 万行，外加 `wxt.config.ts` 与 CI 配置。行号以该提交为准。
> 方法：六路只读审查（翻译核心、后台与配置、整页翻译、划词与输入、灵岛与指令台、设置页与弹窗），主会话再逐条对照代码核实其中 9 条。
> 配套文档：从头设计的取舍与迭代路线见 [`2026-12-20-greenfield-design-and-roadmap.md`](2026-12-20-greenfield-design-and-roadmap.md)。
> 维护方式：修掉一条后，在「状态」列写上 PR 号；整批完成后在批次标题后注明。`docs/known-issues.md` 已登记的限制不在本文重复。

## 1. 结论

- 没有发现 XSS、译文串写或数据损坏类问题。`src/content` 下没有 `innerHTML` 类写入，epoch、reqId、drop 代数三重防串写完整，监听器与定时器的释放路径也都走通了。
- 找到 2 个 P1、30 个 P2、19 个 P3（共 51 条），另有 12 项结构性优化。问题集中在四类边界：元素命名空间、跨 frame 与顶层元素、失焦即存的隐式保存、时限与冷却与并发三套计时的相互作用。
- 验证状态：审查时 `npm run lint`（7 条 CSS 警告，无错误）、`npm run typecheck`、`npm test`（2902 个）均通过；没有跑 build 与 e2e。

「核实」列的含义：

| 标记 | 含义 |
| --- | --- |
| 已核 | 主会话亲自对照代码确认 |
| 实测 | 审查代理在 Chrome 里用脚本验证过浏览器行为 |
| 读码 | 审查代理读代码推出，未在真机或真实站点复现 |
| 待验 | 依赖浏览器行为或外部接口格式的推断，动手前要先真机确认 |

严重度：P1 影响正确性或安全、常见场景可触发；P2 边界场景下的错误；P3 影响小或属于卫生问题。

## 2. 批次总览

| 批次 | 主题 | 条数 | 规模 | 建议时机 |
| --- | --- | --- | --- | --- |
| A | P1 与安全隐私 | 6 | 小，各自独立 | 立即，M3e 合并后第一件事 |
| B | 整页翻译的正确性 | 8 | 中，集中在 `src/content` | A 之后 |
| C | 调度、provider 与后台 | 12 | 中 | 与 B 可并行，文件不重叠 |
| D | 页内浮层与跨 frame | 16 | 中到大，建议先做浮层协调器 | B、C 之后 |
| E | 设置页与弹窗 | 9 | 小 | 任意时机，可穿插 |
| F | 结构性优化 | 12 | 大，逐项立项 | 动到相关模块时顺带做 |

排序理由：A 里每条都是几行到几十行的独立修复，且包含会让用户直接受损的两条（图表标签消失、密钥没存上）。B 与 C 修的是「翻译结果不对或不出现」。D 的问题多数出自四个浮层各写一套宿主逻辑，先收敛再修更省事。F 不单独排期，避免为重构而重构。

每个批次仍按 `HANDOFF.md` 第 7 节的流程走：方案、审查、实现与回归用例、check、文档、PR。

## 3. 批次 A：P1 与安全隐私

| 编号 | 级别 | 问题 | 位置 | 触发与后果 | 修法方向 | 核实 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | P1 | SVG 与 MathML 没有被跳过 | [`dom-rules.ts:25`](../../src/content/dom-rules.ts)、`:204`；`segment.ts:212` 同类 | `SKIP_TAGS` 存大写 `'SVG'`、`'MATH'`，而非 HTML 命名空间元素的 `tagName` 是小写。D3、Mermaid、ECharts 的每个 `<text>` 被当成独立段落送翻，译文插进 `<text>` 不渲染；切到「仅看译文」后图表标签消失。带行内公式的段落在公式处被拆成几段，`<annotation>` 里的 TeX 也会发出去。图标 SVG 的 `<title>` 并入句子。 | 比较前统一大写，或按 `namespaceURI` 判断；补真实浏览器下的回归用例（happy-dom 掩盖了这个问题） | 已核、实测 | 已修（#117，`docs/plans/batch-a-fixes.md` PR 1） |
| A2 | P1 | 密钥输入框按 Tab 或点「显示」后不保存 | [`EngineItem.tsx:379-387`](../../src/entrypoints/options/EngineItem.tsx) | 草稿非空时「显示」按钮是下一个焦点，`onBlur` 见到 `data-keep-key` 直接返回，之后再没有触发 `saveKey()` 的时机。连通测试用的是草稿，照样通过；切页后草稿丢失，翻译时报 401 或未配置。占位文案写的是「离开输入框时自动保存」。 | 切换显示后把焦点还给输入框，或「显示」按钮失焦时也保存；补 `engine-item.test.ts` 用例 | 已核 | 已修（#118，`docs/plans/batch-a-fixes.md` PR 2） |
| A3 | P2 | 密钥明文存在内容脚本可读的 `storage.local` | [`secrets.ts:72-95`](../../src/lib/translate/secrets.ts)；全仓库没有 `setAccessLevel` | 内容脚本注入所有 http/https 页面，本身就在读 `storage.local`。渲染进程被攻破或内容脚本出漏洞时，可直接读到全部密钥、配置里的地址与模型、整个术语库。消息通道上的防护（只回后四位、发送方校验）对这条路径不起作用。 | 密钥挪到扩展源的 IndexedDB（已有 `idb` 依赖），写一次性迁移；`config` 与 `siteMemory` 内容脚本要直读，不能整体收紧 | 已核 | |
| A4 | P2 | 密码框切到「显示密码」后不再被排除 | [`target.ts:20`](../../src/content/input/target.ts)、`:116-125` | 只按 `type=password` 以及 `autocomplete` 的 `one-time-code`、`cc-*` 排除。站点把 `type` 改成 `text` 后，在该框里触发快捷键或右键菜单，明文密码会发给翻译服务，译文还会写回框里。 | 排除表加上 `current-password`、`new-password` | 已核 | 已修（#118，`docs/plans/batch-a-fixes.md` PR 2） |
| A5 | P2 | Gemini 文本模式不检查正常结束，截断译文会入缓存 | [`gemini.ts:70-113`](../../src/lib/translate/providers/gemini.ts)，对照 `openai-compat.ts:96` | 划词或输入翻译时，流被中间代理提前关闭，或以未列入集合的 `finishReason` 结束，循环正常退出，半截文本当作完整译文返回并缓存 7 天。 | 记录是否见到正常的 `finishReason`，没见到就抛可重试的中断错误 | 已核 | 已修（#118，`docs/plans/batch-a-fixes.md` PR 2） |
| A6 | P3 | 删除自定义服务后不回收主机权限 | [`host-permission.ts:51`](../../src/lib/host-permission.ts)；全仓库没有 `permissions.remove` | 加过 `https://a.example/*` 再删掉该服务，密钥会被清掉，主机权限永久保留。 | 删除或改地址后，没有其他服务用到该源时调 `permissions.remove` | 读码 | 不做：Chrome 对注入所有网页的扩展拒绝收回主机权限（`docs/plans/batch-a-fixes.md`「A6 的处理」） |

## 4. 批次 B：整页翻译的正确性

| 编号 | 级别 | 问题 | 位置 | 触发与后果 | 修法方向 | 核实 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | P2 | 被页面克隆的 `et-tr` 没人认领 | `discover.ts:86`、`dom-rules.ts:204`、[`render.ts:688-732`](../../src/content/render.ts) | Turbo 或 pjax 的快照在后退时恢复、轮播 loop 克隆、`modal.innerHTML = card.innerHTML`。克隆里的 `et-tr` 不在 `rendered` 表里，重扫给克隆根再插一份，每段两份译文；「显示原文」清不掉孤儿译文，「仅看译文」下克隆根上的 `data-et-only` 与内联样式也留下。 | 登记单元时清掉根下不属于 `rendered` 的 `et-tr` 与 `data-et-only`；`restoreAll` 末尾按选择器兜底扫一遍 | 读码 | 已修（#126，`docs/plans/batch-b-fixes.md` PR 2） |
| B2 | P2 | 只改属性的「显示」不触发重扫 | [`mutations.ts:97`](../../src/content/mutations.ts) | 只观察 `childList` 与 `characterData`。启动时页面正被弹窗把应用根标成 `aria-hidden` 或 `inert`（react-modal、Radix），首扫整棵跳过，状态为「完成，0 段」；弹窗关闭只是移除属性，正文不翻译。用 `hidden` 切换的标签页与折叠面板同理。 | 加 `attributes: true` 与 `attributeFilter: ['hidden', 'inert', 'aria-hidden']` | 已核 | 已修（#126，`docs/plans/batch-b-fixes.md` PR 2） |
| B3 | P2 | 「仅看译文」下列表符号、序号、伪元素内容消失 | [`styles.ts:32`](../../src/content/styles.ts)、`render.ts:256` | `[data-et-only]{font-size:0}` 让 `<li>` 的 `::marker` 也变成 0px，圆点和编号全部不见；按 em 定尺寸的 `::before`、`::after` 同样归零。 | 短期：`canBeOnly` 排除 `LI` 等带 marker 的根，或对 marker 单独恢复字号。长期方案见路线文档的「原地替换」 | 实测 | 已修（#125，`docs/plans/batch-b-fixes.md` PR 1） |
| B4 | P2 | 扩展失联后「仅看译文」会留下空白段落 | [`session.ts:907-920`](../../src/content/session.ts) | 标签页处于「仅看译文」时扩展更新或重载，会话 halt 并停掉监听。此后页面重渲染某段冲掉 `et-tr`，根上仍有 `data-et-only`，该段一直空白到刷新；失败占位的「重试」也成死按钮。 | halt 时把所有记录切回双语（`removeOnly` 是纯 DOM 操作，不依赖扩展 API） | 读码 | 已修（#125，`docs/plans/batch-b-fixes.md` PR 1） |
| B5 | P2 | 防循环按文本计数，误伤相同文案的其他段落 | [`session.ts:308-319`](../../src/content/session.ts)、`:852-855`、`:421` | 页面一次刷新冲掉 4 个及以上文本相同的块（多处 “Read more”“Reply”），第 4 个被判为「框架反复丢弃」，该文案在整页、整个会话内不再翻译。 | 键改成根元素加文本（`WeakMap<Element, …>`） | 读码 | 已修（#126，`docs/plans/batch-b-fixes.md` PR 2） |
| B6 | P2 | 段内图片在译文里再出现一次 | `dom-rules.ts:51-60`、`segment.ts:116-125`、`:255-258` | `<p><img 大图><br>说明文字</p>`（WordPress、新闻站常见）。引擎保住占位标签时，双语模式下大图显示两次，带统计参数的图片地址多请求一次。 | 只克隆小图，或段首段尾的图片不克隆 | 读码 | 已修（#125，`docs/plans/batch-b-fixes.md` PR 1） |
| B7 | P2 | 行内自定义元素被浅克隆进译文 | `segment.ts:206-220`、`:261` | 段内有 `<relative-time>` 一类元素时，克隆会再跑一次 constructor 与 connectedCallback，可能盖住译文或重复发请求。按风险提示看待。 | 自定义元素（标签名含连字符）改用纯文本占位 | 待验 | 已修（#125，`docs/plans/batch-b-fixes.md` PR 1） |
| B8 | P3 | 两个单元共用一个截断容器时互相影响 | `render.ts:392` | `data-et-unclamp` 由单条记录独占，先撤掉的那个会把另一个重新截断。 | 按容器引用计数 | 读码 | 已修（#125，`docs/plans/batch-b-fixes.md` PR 1） |

覆盖缺口（不是缺陷，归入路线文档）：open Shadow DOM 与 iframe 内的正文不翻译（`discover.ts:88-91` 只走 `el.children`，`content.ts` 没有 `allFrames`）。

## 5. 批次 C：调度、provider 与后台

| 编号 | 级别 | 问题 | 位置 | 触发与后果 | 修法方向 | 核实 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | P2 | 限流被报成超时 | [`scheduler.ts:702-706`](../../src/lib/translate/scheduler.ts)、`:370` | 429 带 `Retry-After: 60` 而机器翻译时限只有 30 秒，用 `timeoutError()` 结算；同一冷却键下排队的其他任务也被报成超时。页面显示「请求超时」，用户看不出是限流。 | 时限不够重试时，用原来的限流错误结算 | 已核 | 已修（#123）：重试等不及截止时间，或排队等限流恢复而超时的，都报限流 |
| C2 | P2 | 段落时限从提交起算，包含排队时间 | `scheduler.ts:797-802`、`:465`、`:506-512` | LLM 并发 3、时限 180 秒。慢的思考模型或两个标签页同时翻译时，排在后面的批次没发出就超时，正在流式的批次被中途中止，token 白花且不入缓存。 | 时限从开始执行起算，排队另设上限 | 读码 | 已修（#135）：执行从开始算 180 秒，排队另设 15 分钟；划词、输入、字幕与连接测试仍从提交算 |
| C3 | P2 | 工具栏状态点在后台回收后清不掉 | [`action-icon.ts:42`](../../src/lib/action-icon.ts)、`background.ts:149-152` | 翻译完成后后台被回收，`shown` 丢失；用户点「显示原文」，新后台收到 `idle` 后因 `(shown.get(tabId) ?? 'idle') === 'idle'` 早退。点一直留到下次整页导航。开着后台的开发者工具时不回收，所以开发时不易发现；现有单测把早退当成预期。 | 未知标签页收到 `idle` 也照常 `setIcon` | 已核 | 已修（#123） |
| C4 | P2 | 无表头 CSV 里「逗号 + 空格 + 引号」的单元格被静默读错 | [`transfer.ts:253`](../../src/lib/glossary/transfer.ts)、`:207-216` | `foo, "bar, baz"`：空格先进了单元格，引号被当成字面量，逗号再把它切开，译文变成 `"bar`。无表头时该行仍以新词条导入。 | 判断开引号前先忽略前导空白 | 读码 | 已修（#136）：前导空白后的引号能在同一行内配对、且独占单元格时才算；前导空白加跨行的引号单元格仍读错，见已知限制 |
| C5 | P3 | Gemini 配额耗尽被当成普通限流 | `providers/errors.ts:80-106` | `hasQuotaCode` 只认 OpenAI 的 `insufficient_quota`。日配额用完时按 2 秒默认冷却重试，整页每个批次都白发两次请求，会话也不暂停。 | 识别 `RESOURCE_EXHAUSTED` 与响应体里的重试时间 | 待验（Gemini 响应格式凭记忆，先抓一次真实响应） | 已修（#135）：按 `quotaId` 区分每日额度与每分钟限流，等待时间取响应里的 `RetryInfo` |
| C6 | P3 | 缓存层失败时关掉的不是出错的那个连接 | `cache.ts:133-146` | 任务 A 用旧连接失败较晚，此时 `dbPromise` 已指向新连接，A 的 catch 把健康连接关掉，后续事务抛 `InvalidStateError`。一次故障放大成一串缓存未命中，会自愈。 | catch 里只关自己拿到的那个连接 | 读码 | 已修（#136） |
| C7 | P3 | 事务中途抛错时 `tx.done` 没人接 | `cache.ts:170-197`、`:332-338`、`:369-373` | 循环里某个读写拒绝后事务中止，`tx.done` 的拒绝无处理，扩展错误页出现未处理的 Promise 拒绝。 | 统一给 `tx.done` 加 catch | 读码 | 已修（#136） |
| C8 | P3 | 非 2xx 响应体不取消，读取不设上限 | `providers/errors.ts:91-118`、`sse.ts:78-83` | 401、404、5xx 分支既不读也不取消响应体；429 与 400 用 `response.text()` 不限长；SSE 缓冲区对没有换行的超长行不设上限。异常的自定义端点可以让后台内存涨到时限为止。 | 取消不读的响应体；错误体与行缓冲设上限 | 读码 | 已修（#135） |
| C9 | P3 | 回声译文永不缓存 | `scheduler.ts:741-747`、`providers/google.ts:102-120` | 混合语言页面里本该保留的英文整句每次加载都重新翻译；Google 路径还要逐条串行追加一次请求，整批被拖住。 | 重试后仍回声的结果做短期缓存 | 读码 | 已修（#135）：译好的段落先交付；不做短期缓存（回声多半是服务降级，缓存会把坏结果留住） |
| C10 | P3 | 连接测试每次留下一条冷却状态 | `admin.ts:141`、`scheduler.ts:327-334` | 冷却键是 `test:<uuid>`，每次测试新增一条，只随后台回收清空。影响极小。 | 测试结束后删除该键 | 读码 | 不做：每次约百字节，后台回收时清掉 |
| C11 | P3 | `schemaVersion` 没有迁移入口 | `config/parse.ts:48-54`、[`config/client.ts:57`](../../src/lib/config/client.ts) | 后台对旧版本只做「合并默认值再校验」；客户端对任何非当前版本一律回默认值。升到 2 时，从升级到后台首次回写之间，弹窗和内容脚本读到的是默认配置。 | 升版本前先补 `migrate(raw, from)`；客户端对较旧版本走合并 | 读码 | 迁移入口不做：还没有旧版本可迁移；升版本前先补，已在 `CONFIG_SCHEMA_VERSION` 旁写明（#136） |
| C12 | P3 | 自定义端点跟随重定向 | `providers/errors.ts:128` | 带原文的请求体可能被 307 或 308 转到用户未授权的源。 | `safeFetch` 对自定义端点加 `redirect: 'error'` | 读码 | 不做：能转走请求的只有用户自己填的服务，它本来就拿得到原文，Chrome 跨源重定向时会去掉密钥；拦截会弄坏同源的 307 |

## 6. 批次 D：页内浮层与跨 frame

建议先做 `HANDOFF.md` 待办里的 `refactor/overlay-coordinator`：把「宿主挂在哪（`<html>`、模态对话框、全屏元素）」「指针与焦点是否离开了顶层文档」「样式挂载与主题探测」收成一个共用模块，卡片、气泡、灵岛、指令台、区域选择框共用。下表带 ★ 的条目可以在这个模块里一次修完。

| 编号 | 级别 | 问题 | 位置 | 触发与后果 | 修法方向 | 核实 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 ★ | P2 | 划词小点与卡片在模态对话框和全屏下不可见 | [`card.ts:543`](../../src/content/selection/card.ts)、`:616-618` | 宿主固定挂在 `<html>` 下，被顶层元素盖住，对话框外整体 inert。从右键菜单或快捷键打开时请求照发，卡片不可见。 | 照搬 `bubble.ts:170-177` 的 `dialogOf`；全屏元素四处都没处理，一并补 | 已核 | 已修（#132）：网页自己的弹出层里也一样；元素全屏待真实 Chrome 手验 |
| D2 | P2 | 输入翻译按 Esc 取消时网页也会收到 | [`input/session.ts:272-277`](../../src/content/input/session.ts) | 只有 `preventDefault`。在按 Esc 关闭编辑器的站点（聊天应用的编辑消息、撰写弹窗），取消翻译的同时可能关掉编辑器或丢草稿。 | `inFlight()` 为真时补 `stopImmediatePropagation()` | 已核 | 已修（#123）：连同长按重复与松开一起拦下（`src/content/swallow-key.ts`，与指令台共用） |
| D3 ★ | P2 | 灵岛展开后指针移进 iframe 不再收起 | `isle/isle.ts:1342-1373` | `pointerout` 的 `relatedTarget` 是 iframe 元素而非 null，`onPointerOut` 直接返回，之后顶层收不到任何事件。 | `relatedTarget` 是 IFRAME 或 FRAME 时按离开处理 | 已核、实测 | 已修（#133）；shadow root 里的 iframe 认不出来 |
| D4 ★ | P2 | 区域选择期间点进 iframe，键盘失效 | `palette/pick.ts:416-426` | 焦点进了 frame，提示条仍写着「Esc 取消」，但 Esc、Enter、方向键都没反应；回到顶层左键点一下又会直接确认一个块。 | 加 `blur` 或 `focusin` 监听，对照 `palette.ts:1136-1141` | 读码 | 已修（#132）：指令台有同样的问题，一并修 |
| D5 | P2 | 区域选择框不跟随布局变化 | `palette/pick.ts:318-349` | 「选择不翻译的区域」只在整页翻译进行中可用，此时译文正不断插入视口。框停在旧位置，与实际会被确认的块对不上。 | 对当前块挂 ResizeObserver，或选择期间每帧重算 | 已核、实测 | 已修（#134）：选择期间每帧重算 |
| D6 ★ | P2 | `<html>` 自身全屏时指令台打不开 | `palette/palette.ts:1359`、`:1155` | 阅读模式、幻灯片常用 `documentElement.requestFullscreen()`。此时宿主本来能显示，但 `openPalette` 见到 `fullscreenElement` 就静默返回。 | 只在全屏元素不是 `documentElement` 时拒绝 | 读码 | 已修（#123）：真实 Chrome 里待手验（无头模式不允许网页全屏） |
| D7 | P2 | 翻译失败只靠小点变色表达 | `isle/isle.ts:928-945`、`isle/styles.ts:21,26` | 播报区只播「开始」和「完成」，读屏用户不知道失败；10px 小点从琥珀变珊瑚，红绿色弱者难分辨。 | 失败时播报，并加形状或图标区分。新文案需用户确认 | 读码 | 已修（#133）：播报失败段数，小点加叹号 |
| D8 ★ | P2 | 在指令台或灵岛里点击，网页的「点外面关闭」会触发 | `palette/palette.ts:146-158`、`isle/isle.ts:1438-1442` | 隔离列表只有按键和输入类事件，`pointerdown`、`click`、`wheel` 会以宿主为目标冒泡到网页。网页自绘的弹层被关掉；劫持滚轮的站点在列表上滚轮会翻页。 | 隔离列表补上指针与滚轮事件 | 读码 | 已修（#132）：松开类事件不拦，捕获阶段监听的网页仍收得到 |
| D9 ★ | P2 | 灵岛宿主被网页移除后不会自愈 | `isle/isle.ts:830-842`、`:909-923` | 网页整体替换 `<html>` 的子节点后，灵岛在本次会话内消失。指令台与选择框都查了 `isConnected`，只有灵岛没查。触发频率未知。 | 状态更新时检查 `isConnected` 并重挂 | 已核、实测 | 已修（#133）：同一次翻译最多接回 3 次 |
| D10 ★ | P2 | 模态对话框的查找有两个盲区 | `palette/palette.ts:357-368` | 取的是文档顺序里最后一个 `:modal`，不是最上层那个；`querySelectorAll('dialog')` 进不了 shadow root。宿主挂错位置后聚焦失败，静默关闭。 | 从 `activeElement` 向上找，穿透 shadow | 读码 | 已修（#132） |
| D11 | P2 | 窗口缩放或页面重排后，小点和卡片位置过期 | `selection/card.ts:1400-1429`、`:1786-1788` | 小点状态下 `onResize` 只更新视口尺寸；`track()` 按选区外接框做刚性平移，文字重排时卡片角偏离选区末尾。 | 像 `watch.ts:153-156` 那样用最后一个 client rect 重算锚点 | 已核、实测 | 已修（#134）：窗口变宽时小点拉成横杠也已修 |
| D12 | P2 | 长原文用在线声音朗读会中途静音 | `selection/speech.ts:57-63`、`:189-194` | 机器上没有增强本地声音时，在线 Google 声音排在前面；它读约 15 秒后静音且不发 `end`，按钮最长停在「停止」60 秒。 | 按句切分排队，或长文本改用本地声音 | 待验 | |
| D13 | P3 | 取消固定后一滚动卡片就收起 | `selection/card.ts:1412-1421`、`:1487-1490` | 注释写「留在原地」并把 `side` 设成 `fixed`，但 `follow()` 不看这个值。 | `follow()` 尊重 `side` | 已核 | 已修（#134） |
| D14 | P3 | 朗读可用性判成不可用后不再重查 | `selection/card.ts:1345-1350` | 第一次打开卡片时语音列表 1 秒内没到，朗读按钮在本页一直置灰。 | 为 `false` 时每次打开卡片重查 | 已核 | 已修（#134） |
| D15 | P3 | 语言检测不可靠时朗读用浏览器默认声音 | `selection/card.ts:1667-1669`、`speech.ts:261` | 英文系统上选一句短日文，默认英文声音去读。属既定取舍（m3a 方案 4.5），但结果不好。 | 复用指令台按文字系统兜底的做法 | 读码 | |
| D16 | P3 | 点模式按钮时灵岛阴影闪一下 | `isle/isle.ts:1010-1018`、`:656-666` | `setMode` 只动指示条，却调了 `kick()`，阴影层被置零约 250ms 后再淡入。 | 模式切换不走 `kick()` | 读码 | 已修（#133） |

## 7. 批次 E：设置页与弹窗

| 编号 | 级别 | 问题 | 位置 | 触发与后果 | 修法方向 | 核实 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | P2 | 弹窗显示模式切换失败后不回滚 | [`popup/App.tsx:406-407`](../../src/entrypoints/popup/App.tsx)、`:486-489` | 点「仅译文」后 `page.setMode` 失败，`state.mode` 没变，effect 不重跑，滑块停在错误一侧。 | 失败时回滚，参照 `page-session.ts:135` | 读码 | 已修（#123） |
| E2 | P2 | 对话框在矮窗口或内容长时底部按钮被裁掉 | `options.module.css:863-865` | `.dialog` 顶部外边距 96px，没有自设 `max-height`。导入一个有几十行无效行的 CSV 时，「导入」「重新选择」落到视口外。 | `max-height: calc(100dvh - 112px)`，中段滚动、页脚固定 | 已复现（真实 Chrome） | 已修（#137） |
| E3 | P2 | Chrome 应用商店页面提示「需要刷新这个网页」 | `popup/inspect-page.ts:29`、`panel-state.ts:18-20` | 商店页是 https，通过了协议判断，但内容脚本永远注入不了。刷新永远无效。 | 对已知受限主机直接归为 blocked | 读码 | 已修（#123） |
| E4 | P2 | 密钥状态不跟随存储变化 | `options/hooks.ts:29-45`、`popup/App.tsx:70-72` | 标签页 A 换了密钥，标签页 B 或已打开的弹窗仍显示旧后缀。两次读取都失败时，内置引擎一直显示「未配置」，要重载页面。 | 监听密钥存储的变化后重新拉取。若先做 A3，改为后台广播 | 已复现（真实 Chrome） | 已修（#137） |
| E5 | P3 | 文本字段保存失败后草稿与已存值分叉 | `EngineItem.tsx:118-178` | 模型或名称失焦提交失败时只有 6 秒顶部提示；输入框保留新值，连通测试用草稿并可能通过。 | 字段级错误提示，或失败时回填已存值 | 已复现（真实 Chrome） | 已修（#137） |
| E6 | P3 | 术语库只读时「添加、编辑、删除」仍可点 | `GlossaryPage.tsx:181`、`:259-278` | 导入导出已按 `readOnly` 禁用，这三个没有，用户填完表单才被后台拒绝。 | 一并禁用 | 读码 | 已修（#137） |
| E7 | P3 | 删除自定义服务后焦点丢到 body | `ServicesPage.tsx:41-56` | 风格页与术语页都用了 `useRefocus`，服务页没有。 | 补上 | 已复现（真实 Chrome） | 已修（#137） |
| E8 | P3 | 添加服务对话框关闭后密钥明文留在组件状态 | `AddServiceDialog.tsx:54`、`:119-124` | 草稿只在下次打开时重置。 | 关闭时清空 | 已复现（真实 Chrome） | 已修（#137） |
| E9 | P3 | 通用页译文样式预览永远是中文样例 | `GeneralPage.tsx:77-86`、`:295` | 目标语言为日语的用户看到的是简体中文译文，与欢迎页不一致。 | 按目标语言取样例。新文案需用户确认 | 读码 | 已修（#137） |

## 8. 批次 F：结构性优化

不单独排期；动到相关模块时评估是否顺带做。前四项收益最大。

| 编号 | 主题 | 现状 | 建议 |
| --- | --- | --- | --- |
| F1 | 单元状态机 | `session.ts:203-229` 用十来个 Set 拼出隐式状态，`forget`、`hold`、`exclude` 各手写一份不同的删除清单 | 改成 `Map<Unit, { status, … }>`，`state()` 换成计数器。`card.ts` 的约 60 个 `let` 同理，把「跟随方式」收成一个显式字段 |
| F2 | 重扫粒度 | `mutations.ts:89` 只记 `target`，toast、广告 append 到 `body` 等于全页重扫，无限滚动累计 O(N²) | 纯新增的变更只扫 `addedNodes`；`settle` 按根建索引（`session.ts:817-825`） |
| F3 | 浮层基建 | 卡片、气泡、灵岛、指令台各写一套宿主、样式挂载、主题探测、顶层挂载，行为已不一致 | 即批次 D 的前置重构 |
| F4 | 调度器分层 | `scheduler.ts` 884 行，撤回与裁决是 LLM 批协议的事却在通用调度器里；并发按引擎种类全局计数，一个卡住的端点拖住其他 LLM | 通用队列与 LLM 批协议分开；并发按冷却键计，再加全局上限 |
| F5 | `service.run` | 350 行单函数，有无术语两条平行路径（`service.ts:414-456`、`:548-632`） | 收敛成一个「变体」描述加一条管线；同语言检测挪到查缓存之后 |
| F6 | 配置校验 | 后台 zod、客户端手写 `normalizeConfig`、术语手写守卫并存；配置每次请求重读并全量校验 | 客户端只做版本判断与合并默认值；配置改用「内存快照 + `storage.onChanged` 失效」 |
| F7 | 懒翻译粒度 | 以根元素为单位，混合块下所有 run 一起发出；`viewport.ts:15` 的 `rootMargin` 对内层滚动容器不生效 | 以单元为单位；加 `scrollMargin`（Chrome 120+） |
| F8 | 缓存读写 | 事务里逐键串行等待；每次命中都重写整条记录；读时同步等过期清理 | 并发发出 get；`lastUsedAt` 距上次超过一天才写；清理挪到读之后 |
| F9 | 整批校验失败的放大 | 20 段里一段坏掉，最多 19 段全部撤回并各自单段重发 | 撤回段改为小批重发；容忍字符串形式的数字编号（`codec.ts:251`） |
| F10 | 弹簧与避让 | 7 根弹簧换来约 2% 过冲；避让探测只在挂载、展开、resize 时跑，悬停展开时同步做约 38 次 `elementsFromPoint` | CSS `linear()` 过渡，估计省约 300 行；避让只保留「让开底部通栏」，或改成可拖动 |
| F11 | 重复代码 | 四份相同的 `enqueue` 队列；分段控件重复 8 处；「就地确认删除」重复 4 处；2000 字上限写了三份；`options.module.css` 1832 行单文件 | 抽 `createSerialQueue()`、`<Segmented>`、`useDraftField`；CSS 按页面拆开 |
| F12 | 测试环境 | happy-dom 掩盖了 A1 这类命名空间问题 | 分段与跳过规则放到真实 Chromium 里跑，并存一批真实站点的 HTML 快照做黄金用例 |

线上未使用、可直接删的代码：`port.ts` 的 `cancelAll`（`:357`）、服务端无 id 的 cancel 分支（`:175`）、`listenPort`（`:185`）；`background.ts:64` 的 `app.getStatus` 处理器；`codec.ts:649` 的 `settleWithSplit`；`cache.ts:402` 的 `sweepExpired`；`parse.ts:95-105`、`:125-130` 的数组修复分支。删之前用 `findReferences` 再确认一遍。

## 9. 核查过、没有问题的方向

记在这里，避免下次审查重复花力气：

- **XSS**：译文与原文只走 `textContent`、文本节点和净化后的克隆；`src/content` 下没有 `innerHTML`、`insertAdjacentHTML`、`outerHTML`。
- **防串写**：epoch、reqId、drop 代数、`stillSame` 摘要；划词卡片同时比对序号与原文。
- **MutationObserver 自触发**：自家节点的增删被正确过滤。
- **后台监听器**：全部在 `defineBackground` 顶层同步注册。
- **读-改-写并发**：config、glossary、secrets、siteMemory 都只由后台写，各自走串行队列；多标签页不会整体覆盖。
- **发送方校验**：没有 `externally_connectable`，也没有外部消息监听，网页与其他扩展进不来。
- **权限申请**：都是点击后的第一个 await，在用户手势内。
- **右键菜单**：只在安装与启动时重建，后台重启不会重复创建。
- **存储配额**：没有用 sync；术语库最坏约 0.65 MB。
- **术语匹配性能**：500 条 × 2000 段粗测约 174 ms。
- **i18n**：三份语言文件各 484 个叶子键，键集合与占位符一致。
- **manifest**：用 `activeTab` 而非 `tabs`，可选主机权限按源申请，按需模块用动态地址。
