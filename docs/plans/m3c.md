# M3c 指令台与灵岛键盘：范围与拆分

> 状态：**第 2 稿已获用户批准**（2026-11-23，含体积预算 content 7.75 KB、page-runtime 28 KB、palette-runtime 15 KB，以及「新增文案」一节的文案方向；路线图变更同步到方向文档第 7 节与 HANDOFF）。第 1 稿经过 Opus 对抗式审查，结论是「改后可批准」：阻断 2 项、重要 9 项、建议 9 项，已逐条处理，处理记录见附录 A。本文只记范围、拆分与决定，各 PR 的实施记录在实现时补到对应小节。

## 结论
M3c 拆成 6 个可以独立合并的小 PR：
1. 指令台本体：新增按需模块 `palette-runtime.js`，新增快捷键 `⌃⇧K`（Windows/Linux 上是 `Alt+Shift+K`），建立指令注册表。
2. 设置入口与快捷键显示。
3. 快速翻译框。
4. 翻译一个区域。
5. 不翻译一个区域。
6. 从灵岛 ⌘ 打开指令台。

灵岛本身仍然只响应指针，不进入网页的 Tab 顺序。键盘用户统一从指令台进入：灵岛上的每个操作都有对应的指令，「灵岛键盘」由指令台来实现。

## 范围来源与核对
- `docs/plans/ui-isle-direction.md`：
  - 第 1 节「所有操作都是指令」。
  - 第 2 节第 2 条：指令台用 `⌃⇧K`，界面上显示实际生效的快捷键。
  - 第 2 节第 10 条：键盘与读屏。
  - 第 4 节第 3、4 条：快速翻译框、按情境排序。
  - 第 7 节「M3（交互）」一行。
- `docs/plans/m3b.md`：
  - 第 15 行：按住切换在 M3c 登记为 `paragraph.toggle`。
  - 第 28 行：区域选择器移到 M3c，不做 CSS 路径记忆。
  - 「不做」：右键菜单不加项。
  - 第 5 节：局部会话不做全量扫描，按住有 2 万字上限。
- `docs/plans/m3a-selection.md:179`：Esc 一次只关一层。
- `docs/plans/m2b-lazy-runtime-and-isle.md`：
  - 按需模块必须是单文件、零 import，不能出现扩展地址。
  - 偏差记录：「焦点进入灵岛内部留到 M3 随指令台补齐」。
- `docs/plans/m3d.md:38`：常驻层要加逻辑时，先瘦身再谈预算。
- **与既定约定的偏离**（批准时一并确认）：
  1. 方向文档第 5 节第 1 条要求「小点、灵岛、指令台是同一个 DOM 元素」，第 8 条要求「挂在同一个 Shadow 宿主下」。本方案改为：指令台单独用一个宿主 `ET-PALETTE`，只在视觉上贴着灵岛，并用同一组弹簧参数（300/30）拉出。原因：
     - page-runtime 只剩约 1 KB 余量；
     - 零层，也就是页面还没翻译时，也必须能打开指令台，而灵岛只在整页会话期间挂载（`isle.ts:121-123`）；
     - 要把灵岛改成能装下任意内容的形变容器，就得重写 `isle.ts` 的挂载状态机，风险远大于收益。
  2. 方向文档第 2 节第 10 条要求「灵岛展开后焦点进入灵岛内部」。本方案改由指令台承担键盘操作，理由见决定 4。这一条同时了结 M2b 留下的那处偏差。
  3. 方向文档第 7 节把磁吸生长、`⌥` 偷看原文、段落「原」按钮的生长动效排在 M3。本方案不在 M3c 做这三项，**另行排期**。批准后同步修改方向文档第 7 节和 HANDOFF 路线图，原因见「不做」。
  4. `m3b.md` 第 15 行写的「登记为 `paragraph.toggle`」不做：按住切换需要指针坐标，指令台里没有这个输入。批准后在 m3b.md 该处加注。
  5. `docs/dom-contract.md:19` 列出了插件自己的宿主。PR1 补上 `et-palette`，PR4 补上 `et-pick`，按约定在 CHANGELOG 标「DOM 约定变更」。
- 已核对、不冲突的：
  - HANDOFF「默认快捷键不用 Option 组合」。
  - `m3d.md` 决定 5：区域排除只在页面生命周期内有效，不持久化。
  - commands 配额：上限 4 个，现有 2 个，本批再用 1 个。

## 借鉴 FluentRead（本地 `/Users/jiangding/FluentRead`，只借思路）
| 机制 | FluentRead 做法 | 本批取舍 |
|---|---|---|
| 命令面板 | 没有。快捷键全部是页面内的 keydown，页面失焦或焦点在输入框里时都不生效 | 用 `chrome.commands`，在网页输入框里也能打开，这是差异化 |
| 区域选择 | `section-translation/content/picker.ts`：<br>• 悬停高亮块；↑ 扩大、↓ 缩回、Enter 确认、Esc 退出（`:896-917`）；正在编辑时让出按键（`:907-911`）<br>• 拦截 mousedown/mouseup/click/dblclick/auxclick 和 pointerover/mouseover，右键退出（`:73-75,890`）<br>• 只认 `isTrusted`；悬停有稳定窗，到期后复验 | 照搬键位、完整的拦截列表、右键退出、可信事件校验和到期复验<br>不做「记住此区域」 |
| 悬浮球键盘 | `FloatingBall.vue:26-100`：按钮 `tabindex=0`，focusin 时展开 | 不学，因为违背「不往网页 Tab 顺序插焦点」 |
| 输入框就地翻译 | 在可编辑区连按三次空格，原地写回 | 不在本批（见「不做」） |

## 差异化
- 针对「每页默认显示浮球、需要逐站关闭」：
  - 指令台不常驻，按 `⌃⇧K` 才出现；
  - 零层页面上不留痕迹。
- 针对竞品的快捷键在输入框里失效：
  - 走 `chrome.commands`，焦点在网页输入框里也能打开；
  - 关闭后把焦点和选区原样还给网页；
  - 指令台里打的字不会触发网页快捷键（决定 4）。
- 同一个入口既能「找功能」，也能「临时翻一句」；翻译方向会自动反转（决定 7），中文用户打中文，得到的是英文。

## 架构

```
chrome.commands "open-palette" ──► background（context-menu.ts onCommand）
                                      │ tabs.sendMessage(frameId 0) "palette.toggle"
灵岛 ⌘（PR6）──► page-runtime ──deps.openPalette()──┐
                                                   ▼
                   content bootstrap（常驻）：palette.toggle → 按需加载 palette-runtime（失联判断同划词）
                                                   │ PaletteRuntimeDeps（通用 send + 动作表）
            ┌──────────────────────────────────────┼──────────────────────┐
            ▼                                      ▼                      ▼
  动作表（bootstrap，与消息处理共用）      后台窄消息（PR2）：        region（PR4/PR5）
  start/stop/toggle/setMode/              options.open、shortcuts.get   session.region(kind, el)
  retryFailed/state；closeCard
```

依赖都是单向的：palette-runtime 只认 bootstrap 借给它的 deps，不 import 其他按需模块，也不读扩展地址。

## 关键决定

**决定 1：指令台是第三个按需模块 `palette-runtime.js`；常驻层预算申请 7.75 KB**
- 沿用 `runtime-contract.ts` 的工厂约定：
  - 注册键：`Symbol.for('islet-translate.palette-runtime')`。
  - 接口：`PaletteRuntime { toggle(args), close(), dispose() }`。
  - 依赖：`PaletteRuntimeDeps`，所有后台消息都走一个通用的 `send`。
- 常驻层增加以下几项：`palette.toggle` 消息处理、加载器（失败与失联走 `isContextLost`）、动作表、打开指令台前关闭卡片。
- 审查实测（附录 A 的 I1）：
  - 抽出通用加载器只省 −9 B（gzip 已经压掉了重复代码），瘦身走不通；
  - 最小实现会到 7.53–7.57 KB。
  - 因此**申请把 content 提到 7.75 KB**，PR1 合并时生效，并附上实测值。

**决定 2：注册表在 palette-runtime 里，内核动作在 bootstrap 里只写一份**
- bootstrap 现在逐条注册 `page.*` 消息（`bootstrap.ts:141-173`）。改为先建一张动作表，再用它注册消息，指令台通过 deps 调用同一张表。面板、快捷键、指令台从此走同一份实现。
- 灵岛按钮和按住手势仍然直接调用会话。它们调的是同一组方法，为了形式上统一去改动 page-runtime 不值得。
- 每条指令只有这些字段：
  - `id`；
  - `title`（i18n key）；
  - `keywords`（英文别名）；
  - `when(ctx)` / `rank(ctx)` / `run(ctx)`。
- `ctx` 是 `state()` 加上「最近一次快速翻译的结果」。
- `state().halted` 为真时，所有指令都不可用，列表只显示一行「扩展已更新，请刷新页面」，复用现有的 `page-unreachable` 文案。

**决定 3：后台只加两条窄消息，内容脚本不写配置**
- 删掉第 1 稿里的「停靠到…」指令：设置页已经有这一项（`GeneralPage.tsx:407`），内容脚本写配置还会多一条路径。
- 新增 `options.open`：后台调用 `runtime.openOptionsPage()`。
- 新增 `shortcuts.get`：后台调用 `commands.getAll()`，返回实际生效的键。注册失败的键是空串，空串不显示。
- 两条消息都校验 `sender.tab` 且 `frameId === 0`，做法同 `page.status`（`background.ts:115`）。它们只读或只做导航，不改任何存储。

**决定 4：键盘、焦点与按键隔离**
- **打开时**：
  - 记下 `document.activeElement`（深入 open shadow；焦点在 iframe 里时就是 iframe 元素本身）和当前选区；
  - 把焦点移进指令台的输入框。
- **关闭时**：
  - 焦点和选区还回原处；
  - 原元素已经不在文档里时，不再还焦点。
- **按键隔离（阻断项 B1）**：指令台在封闭 Shadow 里，按键冒泡到 document/window 时，事件目标被改写成宿主，网页的快捷键库会以为用户不在输入框里，于是在 GitHub 打 `s`、在 YouTube 打 `k`、在 Gmail 打 `e` 都会触发网页动作。处理办法：
  - 在 Shadow 内的输入框和根节点上，对 `keydown`、`keypress`、`keyup`、`beforeinput`、`input` 调用 `stopPropagation`，Esc 也一样。
  - 网页在 window/document **捕获阶段**注册的监听会先收到按键，这一层拦不住，作为残余风险写进「最脆弱的假设」。
- **指令台内部**：
  - 输入框是 `role=combobox`，列表是 `role=listbox`，当前项用 `aria-activedescendant` 指出。
  - ↑↓ 只移动高亮；Tab 和 Shift+Tab 留在指令台内。
  - 结果和状态通过 `aria-live="polite"` 播报。
- **输入法**：`isComposing` 或 `keyCode === 229` 时，Enter 和 ↑↓ 都交给输入法处理。
- **再按一次快捷键**会关闭指令台，即 `toggle`。
- **网页别处按下指针**时关闭指令台，与灵岛 `isle.ts:1284-1288` 的行为一致。
- **按住手势**：焦点在自己的宿主（`isOwnNode(activeElement)`）里时，`hold/watch.ts` 的 `isTypingFocus` 视为正在输入。这样在指令台里按住 Ctrl，不会切换指针下的段落。这是常驻层改动，体积已计入决定 1 的申请。
- **灵岛按钮**保持 `tabindex=-1` 和 `keepFocus`：灵岛上的每个操作都有对应的指令，所以键盘能完成全部灵岛操作。

**决定 5：Esc 只有一层：指令台、划词卡片、区域选择三者互斥**
- 打开指令台时，bootstrap 先关闭卡片和小点（`selection.close()` 加 `hideDot()`）。
- 卡片因快捷键或右键菜单打开时，bootstrap 先关闭指令台。
- 进入区域选择时，指令台已经关闭。
- 同一时刻只有一个浮层开着，所以不需要排层级，也不用改 `card.ts`。
- 灵岛展开着、同时又打开了指令台时：灵岛的 `onKeyDown`（`isle.ts:1290-1298`）在发现 `ET-PALETTE[data-open]` 时让步，规则与它现在让给 `ET-SELECTION` 一样。这是 PR1 对 page-runtime 唯一的改动。
- 宿主标签 `ET-PALETTE`、`ET-PICK` 加进 `dom-rules.ts:130-131` 和 `isOwnNode`（`selection/watch.ts:41-46`）。
- Shadow 模式沿用 `env.shadowMode ?? 'closed'`。

**决定 6：位置**
- 灵岛可见时（PR6）：从灵岛朝页面内侧拉出，顶边对齐灵岛。
- 灵岛不可见时：
  - 停靠在左侧或右侧：从该侧边缘拉出，竖直位置在视口 30% 处；
  - 停靠在底部：在右下角向上拉出。
- 宽度为 `min(420px, 100vw - 32px)`。
- 开启 `prefers-reduced-motion` 时直接到位，只保留不超过 120 ms 的透明度变化。
- 材质只引用 `tokens-isle.css`。
- PR1 开工前，先在 Design 原型里新增「指令台 M3c」画板，覆盖：亮暗两种宿主、三种停靠、零层和灵岛旁两种位置、快速翻译结果态、区域选择遮罩。由我们出终稿并自行决定，实现后附截图汇报。

**决定 7：快速翻译的方向会自动反转（重要项 I6）**
- 翻译前，先用 bootstrap 借出的 `detectLanguage`（与划词卡片同源）判断输入的语言：
  - 输入**是**目标语言时，改为译成英文；
  - 目标语言本身就是英文时，译成浏览器的界面语言；
  - 界面语言也是英文时，提示「已经是目标语言」，不发请求。
- 请求带上 `target` 和 `force`。协议已经支持这两个字段（`protocol.ts:155,164`），后台不用改。
- 不新增配置项。

## 指令表
| id | 标题（zh_CN，待确认） | 可用条件 | 情境排序 | 执行 | PR |
|---|---|---|---|---|---|
| `page.translate` | 翻译此页 | 空闲，或局部会话 | 空闲时排第一 | `start()` | 1 |
| `page.restore` | 显示原文（结束翻译） | `phase !== 'idle'`，**包括局部会话** | — | `stop()`（同时清掉局部译文） | 1 |
| `view.bilingual` / `view.translationOnly` | 双语对照 / 只看译文 | 整页进行中，且不是当前模式 | — | `setMode` | 1 |
| `retry.failed` | 重试失败的段落 | `failed > 0` 或有 `engineError`（与 `isle.ts:126-128` 的 `hasRetry` 一致） | 排第一 | `retryFailed()` | 1 |
| `engine.switch` | 整页进行中：切换翻译服务…<br>空闲时：用…翻译此页 | 总是可用 | — | 进入二级列表（`engine.options`），选中后调用 `start({engine})` | 1 |
| `options.open` | 打开设置 | 总是可用 | 排最后 | `options.open` | 2 |
| `region.translate` | 选择要翻译的区域 | 空闲，或局部会话 | — | 进入区域选择 | 4 |
| `region.exclude` | 选择不翻译的区域 | 整页进行中 | — | 进入区域选择 | 5 |

- 匹配规则：
  - 去掉首尾空白，不区分大小写；
  - 对标题和 `keywords` 做子串匹配；
  - 标题前缀命中排在子串命中之前，再按情境分和表中顺序排。
- PR2 起，列表每行右侧显示该操作的实际快捷键，例如「翻译此页 ⌃⇧A」。

## 输入语义（重要项 I5）
- **输入为空**：按情境排序列出全部可用指令。Enter 执行高亮项，默认高亮第一项。
- **以 `/` 开头**：只做指令过滤。Enter 执行高亮项。
- **其他输入**（PR3 起）：
  - 列表第一行固定是「翻译“…”」，下面是匹配到的指令。
  - **Enter 永远执行翻译**；要执行指令，必须先用 ↓ 选中它。
  - 这样无论是打「翻译」两个字，还是英文界面里打 `Show`、`Retry`，都不会误触整页翻译或结束翻译。
  - PR3 合并之前，没有翻译行，Enter 执行高亮的第一条匹配指令。PR1 到 PR3 都会在 v0.5.0 之前合并，用户不会经历这次行为变化。
- **翻译结果**：
  - 流式显示在列表上方（方向文档第 4 节第 3 条），可以选中文字。
  - 出结果后，「复制译文」排在第一位，焦点仍在输入框里，按 ↓ 再按 Enter 即可复制。
- **请求层**：
  - 复用 `src/content/selection/request.ts` 的 `createCardRequests`：2000 字上限、SW 重启后重试一次、丢弃迟到帧。
  - palette-runtime 自己建 Port，做法同 `selection-runtime.ts:19-21`。
- 不做朗读、音标、固定。

## 区域选择器（PR4 翻译区域；PR5 不翻译区域）
- **进入**：
  - 执行区域指令后关闭指令台，但**不把焦点还给网页**：焦点留在 `ET-PICK` 宿主里一个隐藏元素上，选择结束后才还。
  - 遮罩本身 `pointer-events:none`，只画高亮框和一行提示「↑ 扩大 · ↓ 缩小 · Enter 确认 · Esc 取消」。
- **拦截（重要项 I4）**：选择期间，在 window 捕获阶段做以下处理，都只对可信事件生效：
  - 键盘：对 `keydown` 和 `keyup` 调用 `preventDefault` 加 `stopImmediatePropagation`，防止网页滚动或提交表单。
  - 鼠标：对 `mousedown`、`mouseup`、`click`、`dblclick`、`auxclick`、`pointerover`、`mouseover`、`contextmenu` 做同样处理；右键等于退出。
  - 按住监听和划词监听都挂在 document 捕获阶段（`hold/watch.ts:154-172`、`selection/watch.ts:288-298`），会排在 window 之后，所以自然收不到事件。**常驻层不用改。**
  - 残余风险：网页如果比我们更早在 window 捕获阶段注册了监听，仍会先收到事件，记为已知限制。
- **候选块**：
  - 取指针下文本节点所在的最近块级祖先，块级判断用 `isInlineElement` 取反；
  - 纯键盘操作时，从视口中心那一点开始取；
  - 跳过自己的宿主、`body`/`html` 和受保护区域。
- **扩缩**：
  - ↑ 换成父级块，并把当前块压栈，最多到 `body` 的子级；↓ 出栈。
  - 指针移到别处时清空栈。
  - 悬停有 80 ms 稳定窗，到期后用 `elementsFromPoint` 复验。
- **高亮框位置**：滚动或缩放时，在 rAF 里重算。
- **体量上限（阻断项 B2）**：
  - `region('translate')` 沿用按住的 2 万字上限（`session.ts:1033-1041` 的 `holdBlock` 同一计数口径）。
  - 超过上限时，高亮框变成珊瑚色，提示「区域太大，可直接翻译此页」，Enter 不生效。
  - 局部会话可以用 `page.restore`（PR1）一次撤销。
- **会话接口**：page-runtime 新增一个方法 `region(kind, root): Promise<boolean>`，返回本次是否有单元加入翻译（PR4 实施时由 `Promise<PageState>` 改定，选择器据此决定是否播报）。
  - **`translate`（PR4）**：
    - 没有会话时，建立局部会话（`scope:'units'`），把 `root` 内的单元全部加入；
    - 已有局部会话时，追加到其中；
    - 单元发现和渲染走 `toggleAt` 的同一路径，只是起点从一个坐标换成一个根元素。
  - **`exclude`（PR5，重要项 I3）**：
    - 只在整页会话里可用。
    - 把 `root` 记入 `excludedRoots: WeakSet<Element>`。判断与 `isExcluded` 并列，放在 `want`、`register` 和渲染批次过滤（`session.ts:406-408,430-436`）三处。
    - 排除时，像 `toggleAt` 那样取消该区域内 pending、sent、queued 的段（`session.ts:1101-1107`），并移除已经插入的译文和加载点。
    - **SPA 路由变化或 `stop()` 时清空**，避免换页后复用同一个容器时，留下无痕迹的「漏译」。
    - 在已排除的区域内按住某段：**解除整个区域的排除**，这块区域恢复翻译。这样就不需要第二套反向集合。
  - bootstrap 动作表新增 `region`。

## 拆分（按顺序；PR2–PR6 都只依赖 PR1，彼此独立）
| 顺序 | 分支 | 范围 | 新文案 | 合并后能用的功能 |
|---|---|---|---|---|
| 1 | `feat/m3c-palette` | 见下方 | 快捷键描述 1 条、指令标题约 6 条、占位与空结果 3 条 | `⌃⇧K` 打开指令台；键盘能完成灵岛上的全部操作 |
| 2 | `feat/m3c-palette-extras` | `options.open`、`shortcuts.get` 及其 sender 校验；`options.open` 指令；列表显示实际快捷键 | 1 条 | 从指令台打开设置，并能看到各项快捷键 |
| 3 | `feat/m3c-quick-translate` | 输入语义、方向反转、流式结果区、复制、过长与错误提示 | 约 4 条 | 临时翻译一句 |
| 4 | `feat/m3c-region-translate` | 区域选择器、拦截、2 万字上限、`region('translate')`、`ET-PICK` 及其 DOM 约定 | 约 4 条 | 只翻译选中的区域 |
| 5 | `feat/m3c-region-exclude` | `region('exclude')`、`excludedRoots` 的三处判断、取消在途请求、路由和 `stop` 时清空、按住时解除 | 约 2 条 | 整页翻译时排除一个区域 |
| 6 | `feat/m3c-isle-entry` | 灵岛 ⌘ 按钮（悬停提示显示实际快捷键）；`PageRuntimeDeps.openPalette` 与 `isleRect`；指令台打开期间灵岛保持展开，并且不把指令台内的点击当作外部点击；失联后 ⌘ 隐藏 | 1 条 | 用指针从灵岛进入指令台 |

> 2026-11-23：用户同意把顺序调整为 PR1 → PR2 → PR6 → PR3 → PR4 → PR5（先做灵岛 ⌘ 入口与铰链位置，再做快速翻译框）。表中序号保持原样，只是实施顺序变了。

PR1 的范围：
- 原型画板。
- `palette-runtime` 模块和 WAR，同步修改：
  - `wxt.config.ts` 的 WAR；
  - `check-size.mjs` 的条目；
  - `check-build.mjs:98-99` 的断言和 `RUNTIME_KEYS`。
- `open-palette` 快捷键：
  - 改 `wxt.config.ts`、`context-menu.ts` 的 `onCommand` 和 `MenuDeps.send` 联合类型；
  - 在 `check-build.mjs:81-90` 补上默认键断言。
- bootstrap：动作表、加载器与失联处理、和卡片互斥。
- 注册表，包括表中标为 PR1 的 5 条指令。
- 焦点与按键隔离。
- `isle.ts` 的 Esc 让步；`hold/watch.ts` 把自己的宿主当作正在输入。
- `ET-PALETTE` 加入 `isOwnNode` 和 DOM 约定。

### 测试
**单测**
- 注册表的 `when`、`rank` 与匹配排序：表驱动，覆盖空闲、整页、有失败、`engineError`、局部会话、`halted`、快速翻译之后七种情境。
- 输入语义：
  - `/` 前缀；
  - 非 `/` 输入时 Enter 永远执行翻译；
  - ↓ 选中指令后再按 Enter；
  - 输入法组合期间按 Enter。
- 方向反转的四个分支。
- 焦点恢复：原元素已被移除；原来有选区；原焦点在 iframe 里。
- 按键隔离：Shadow 内的按键不会到达 document 的冒泡阶段监听。
- 互斥：
  - 打开指令台时关闭卡片和小点；
  - 卡片打开时关闭指令台；
  - 灵岛的 Esc 让步给指令台。
- bootstrap：
  - 消息路径和 deps 路径得到相同结果；
  - 失联后不再加载，只给出刷新提示。
- 后台：两条窄消息校验 sender，空快捷键不显示。
- PR4：
  - 候选块的选取；
  - ↑↓ 栈；
  - 到期复验；
  - 2 万字上限；
  - 已有局部会话时追加单元。
- PR5：
  - 已登记的单元滚入视口后不会翻译；
  - 在途段被取消；
  - 路由变化和 `stop` 时清空；
  - 按住时解除排除。

**e2e**
- 真实的 `chrome.commands` 按键在 CDP 里触发不了，所以用 `h.tell('palette.toggle')` 代替。
- PR1：
  - 打开后焦点在输入框；
  - 在输入框里打 `s`，页面在冒泡阶段收不到；
  - 打「只看」后按 Enter，切换到只看译文；
  - Esc 关闭后，焦点回到原来的页面输入框；
  - 划词卡片开着时打开指令台，卡片会被关闭。
- PR3：
  - 在 mock 引擎下打英文句子，按 Enter 后译文流式出现；
  - 打中文时，请求的 `target` 是 `en`；
  - `/` 前缀不发请求。
- PR4：
  - 用键盘进入区域选择，↑ 扩大，Enter 后只有该区域被翻译；
  - 选择期间点击链接不会跳转，焦点在页面输入框里时 ↑ 不会移动光标；
  - 选中超出上限的区域时，按 Enter 无效。
- PR5：排除一个区域后滚动，区域内已登记的段不出现译文。
- PR6：点 ⌘ 后指令台贴着灵岛，在指令台里点击时灵岛不会收起。

**手测**（每个 PR 都要真机验收）
- 快捷键：
  - 三个平台都能注册；
  - 0.4.0 升级上来的用户能否拿到默认键。
- 网站：
  - Gmail（开启快捷键）、GitHub、YouTube 上打字不会触发网页快捷键；
  - 维基百科上 `Alt+Shift+K` 不和 accesskey 冲突。
- 带焦点陷阱的对话框、`showModal` 对话框、全屏页面（见下节）。
- 亮暗两种宿主、三种停靠位置。
- 4 倍 CPU 降速下，拉出动画的帧率。

## 新增文案（需用户确认，PR1–PR6 合计约 20 条，三种语言同步）
- 快捷键描述：「打开指令台」（manifest，在 `chrome://extensions/shortcuts` 里显示）。
- 输入框占位：「输入指令，或输入要翻译的文字」。
- 列表提示：
  - 空结果：「没有匹配的指令」；
  - `/` 提示：「以 / 开头只搜索指令」。
- 指令标题：见指令表。
- PR3：
  - 「翻译“{text}”」「复制译文」「已复制」「已经是目标语言」；
  - 过长和错误提示复用现有文案。
- PR4：
  - 遮罩提示「↑ 扩大 · ↓ 缩小 · Enter 确认 · Esc 取消」；
  - 「区域太大，可直接翻译此页」；
  - 读屏播报「已翻译该区域」。
- PR5：读屏播报「该区域不再翻译」。
- PR6：⌘ 按钮的 `aria-label`「指令台（{shortcut}）」。

## 快捷键
- macOS：`MacCtrl+Shift+K`（方向文档定稿）。
- Windows / Linux：`Alt+Shift+K`。
  - 不用 `Alt+K`：Chrome 在这两个平台上用 Alt 触发 accesskey，MediaWiki 的 `k` 是「相关更改」。当初 `Alt+S` 就是因为同类冲突放弃的（`wxt.config.ts:52-53`）。
  - `Alt+Shift+K` 与现有的 `Alt+Shift+S` 写法一致。
- 注册失败时（被其他扩展或系统占用），`shortcuts.get` 读到空串，界面上不显示这个键。用户可以在 `chrome://extensions/shortcuts` 里自己绑定，也能从灵岛 ⌘（PR6）进入。

## 体积（需用户批准）
- **content**：7.5 → **7.75 KB**（PR1 合并时生效）。依据是审查实测：瘦身只省 9 B，最小实现在 7.53–7.57 KB，再加上互斥、失联处理和按住判断。
- **page-runtime**：27 → **28 KB**（PR1 起生效）。PR1、PR4、PR5、PR6 都会改动它：Esc 让步、`region` 的两种用法、⌘ 与铰链联动，合计估算约 1.3–1.8 KB。
- **palette-runtime**：新增预算 **15 KB**。估算 PR1 约 8 KB，PR3 约 +2.5 KB，PR4 约 +3.5 KB（引入 `dom-rules`、完整拦截列表、栈与稳定窗）。按实测落地，超出就再申请。
  - 2026-11-24 用户批准：PR3 实测 14.26 KB，超出估算；palette-runtime 预算提到 **18 KB，已批准，PR4 合并时生效**（随 PR4 修改 `check-size.mjs`，PR3 不改）。
- **background**：两条窄消息约 +0.3 KB，在 60 KB 预算内。

## 最脆弱的假设
1. **指令台的输入框拿到焦点后，网页不会把焦点抢回去，也不会在捕获阶段截走按键。**
   - 会出问题的情形：
     - 带焦点陷阱的网页对话框（例如 focus-trap 库）发现焦点落到容器外，会把它拉回去；
     - 网页在 window/document 捕获阶段监听按键，会先于我们的 `stopPropagation` 收到按键。
   - 应对：
     - 指令台打开期间，在 window 捕获阶段监听 `focusin`，焦点被移出时收回一次；
     - 100 ms 内被连续抢走两次，就放弃并关闭指令台；
     - 捕获阶段截键的情况无法根治，手测时在 Gmail、GitHub、YouTube 上确认没有误触，有问题就作为已知限制写进 known-issues。
2. **`showModal` 对话框与全屏。**
   - 指令台宿主在 top layer 之下，会被遮住并变成 inert；同一层里的任何提示条也一样会被遮住。
   - 处理：
     - 检测到 `dialog:modal` 时，把宿主临时挂进该对话框的子树；手测验证焦点和点击是否正常，未实测，PR1 验证；
     - 不可行时，模态对话框打开期间不打开指令台，写进已知限制；
     - 全屏时与灵岛一致，不显示指令台。（2026-12-22 调整：只在某个元素全屏时不显示；整个页面全屏时宿主在它里面，照常打开。）
3. **新的默认快捷键能在三个平台上注册成功，升级用户也能拿到。** 不成立时按「快捷键」一节的兜底处理。

## 不做
- **指令台与灵岛合成同一个 DOM 元素或同一个宿主**：见偏离第 1 条。
- **灵岛按钮进入 Tab 顺序或 focusin 展开**：违背「不往网页 Tab 顺序插焦点」。
- **「停靠到…」指令**：设置页已有，少一条内容脚本写配置的路径。
- **「收入生词本」等情境指令**：生词本在 M5，届时登记 `vocab.add`。
- **磁吸生长、`⌥` 偷看原文、段落「原」按钮的生长动效**：
  - `⌥` 偷看原文与 `page.holdKey = 'alt'` 冲突，需要另行设计；
  - 另外两项是动效打磨，与键盘无关。
  - 三项都另行排期，批准后同步修改方向文档第 7 节和 HANDOFF 路线图。
- **区域记忆（CSS 路径）**：与 `m3d.md` 决定 5 一致。
- **输入框就地翻译**（FluentRead 的连按三次空格）：不在 M3c，需要时另开一批，并兼容富文本编辑器。
- **右键菜单加「打开指令台」**：理由同 m3b。
- **在子 frame 里打开指令台**：快捷键消息只发给顶层 frame；焦点在子 frame 时，指令台在顶层打开，关闭后对 iframe 元素调用 `focus()` 交还焦点。

## 回滚
6 个 PR 只改代码，外加一个快捷键声明和两条只读或导航用的后台消息：
- 不新增配置字段；
- 不写存储；
- 没有数据迁移。

回滚任何一个 PR 都不会留下不兼容的状态。

## 验证
- 每个 PR 合并前：
  - `npm run check`（含体积与 i18n）全绿；
  - `npm run test:e2e` 全绿；
  - check skill 审查到没有阻断问题；
  - 用户真机验收。
- 6 个 PR 全部合并后，评估发 v0.5.0。

## PR1 实施记录（#70，分支 `feat/m3c-palette`）
- **范围**：按「PR1 的范围」实现，视觉按 Design 原型 PaletteM3c 画板定稿（输入行、列表、二级列表、halted、位置、动画；结果区、区域选择、列表脚注「以 / 开头只搜索指令」留给 PR3/PR4）。
- **代码**：
  - 新按需模块 `src/entrypoints/palette-runtime.ts`（WAR、`check-build` 的 WAR / `RUNTIME_KEYS` 断言、`check-size` 条目同步）。
  - `src/content/palette/`：`registry.ts`（指令表与匹配排序，纯函数）、`keys.ts`（按键语义与输入法让步）、`focus.ts`（焦点与选区的保存、交还）、`place.ts`（停靠位置）、`styles.ts`（全部样式）、`palette.ts`（DOM、动画、事件）。
  - `src/content/page-state.ts`：`isActive` / `hasRetry` 从 `isle.ts` 抽出，灵岛与指令台共用，保证「重试」条件一致。
  - bootstrap：动作表 `PageActions`（getState/start/stop/toggle/setMode/retryFailed）同时注册 `page.*` 消息并借给指令台；三个按需模块共用一个懒加载器（失败与失联走 `isContextLost`）；`palette.toggle` 失联时回 `page-unreachable` 且不加载，打开前关卡片与小点；`selection.open` 打开卡片前关指令台。
  - 内容脚本 deps 改为通用 `send`（`listEngines` 也走它），三处 `loadRuntime` 合成一个 `loader`。
  - 快捷键 `open-palette`（`Alt+Shift+K` / `MacCtrl+Shift+K`），后台 `onCommand` 发 `palette.toggle` 到 frameId 0。
  - `isle.ts` 的 Esc 让步给 `ET-PALETTE[data-open]`；`hold/watch.ts` 焦点在自家宿主时视为正在输入；`ET-PALETTE` 加入 `dom-rules.ts` 与 `isOwnNode`。
- **体积**（gzip，含两轮审查修复）：content 7.36 → 7.55 KB（预算 7.75；第 2 轮把 `SKIP_TAGS` 里的 `...HOST_TAGS` 展开改成字面值，content.js 7733 → 7728 B）；page-runtime 26.00 → 26.03 KB（预算 28）；selection-runtime 18.17 → 18.19 KB；palette-runtime 8.89 KB（预算 15）；background 57.52 → 57.59 KB。
- **测试**：单测 +88（1788 → 1876，文件 80 → 85；其中审查第 1 轮 +13、第 2 轮 +5）：注册表表驱动 6 种情境 + 匹配排序、按键与输入法、焦点恢复（元素被移除、选区、iframe、文本框不覆盖选区）、位置、DOM（打开聚焦、按键隔离、Enter / ↓ / Tab / 过滤 / 空结果、Esc 交还焦点与选区、二级列表、halted、点别处、抢焦点 100 ms 规则、全屏、模态对话框、动画与减弱动效）、bootstrap（消息路径与 deps 路径一致、互斥、失联、加载失败重试）、灵岛 Esc 让步、按住手势、`isOwnNode`、快捷键分发。e2e 新增 `tests/e2e/palette.e2e.test.ts` 5 条（62 → 67 通过，2 跳过不变）。
- **与方案的偏差**：
  - 「七种情境」中的「快速翻译之后」属于 PR3（`ctx` 在 PR1 只有 `state`），单测覆盖其余 6 种。
  - `PaletteRuntime.toggle()` 不带参数，PR6 需要灵岛位置时再加。
  - 「显示原文（结束翻译）」复用灵岛现有文案 `isle.modeOriginal`（「显示原文（结束本次翻译）」），「翻译此页」复用 `popup.translatePage`，双语 / 只看译文复用灵岛的模式文案；新增文案 7 条（快捷键描述、`palette.label/placeholder/empty/retryFailed/switchEngine/translateWith`），三语同步；`switchEngine` 三语都以「…」结尾（面包屑去掉它显示，yml 注释已写明）。
  - 二级列表的返回箭头只给指针用（`tabindex=-1`、`aria-hidden`），键盘用 Esc、←、空输入 Backspace 返回；这样不必为它新增无障碍文案。
  - 原型里的尺寸、字号、圆角 token（`--et-h-strip`、`--et-space-*`、`--et-fs-inject-*` 等）在 `tokens.css`，Shadow 里只有 `tokens-isle.css`：按约定写成字面值并在 `styles.ts` 注释里注明对应 token，颜色与阴影仍全部引用 `tokens-isle.css`。
  - 二级列表面包屑：整页进行中用「切换翻译服务…」去掉末尾「…」，空闲时用 `popup.translatePage`。
  - 视图指令的字形方框只在中文界面显示「原 / 双 / 译」，其他语言与灵岛一致画线条图标。
- **审查第 1 轮修复**（check skill，无阻断，重要 4 项与建议 10 项）：
  - 由 Enter / Esc 关闭时，在 window 捕获阶段拦掉同一个键的 keyup（一次，最多 1 s），焦点已还给网页，它不经过 Shadow。
  - 先挂监听再聚焦，聚焦后核对 `shadowRoot.activeElement`：网页的同步焦点陷阱也按「被抢焦点」处理。焦点进入 iframe / frame 时直接关闭。
  - 挂进模态对话框后监听它的 `close`；宿主被移除或因对话框关闭而不可见时，快捷键当作已关闭并重新打开；打开期间进入全屏就关闭。
  - `ET-PALETTE` 进入 `SKIP_TAGS` 与会话的 `isOwn`（与 `isOwnNode` 共用 `dom-rules.ts` 的 `HOST_TAGS`），宿主内联 `display:block !important`；灵岛 Esc 让步改为在整个文档里找 `et-palette[data-open]`；灵岛探测也跳过它。
  - 按住手势只在焦点位于 `ET-PALETTE` 宿主时视为正在输入，灵岛与卡片保持原行为。
  - 隔离的事件补上 paste、copy、cut 与 composition 三件；`Send` 收窄为显式白名单（PR1 只有 `engine.options`）；`palette.translateWith` 去掉占位，直接写「用…翻译此页」。
- **审查第 2 轮修复**：聚焦后（含收回一次之后）`shadowRoot.activeElement` 仍不是输入框就关闭（宿主 inert、网页拦焦点）；keyup 守卫期间同一个键的自动重复 keydown 也在 window 捕获阶段拦下，随守卫移除；`SKIP_TAGS` 写字面值，单测核对 `HOST_TAGS` 每项都在其中；补上「首次聚焦失败、收回后成功」与「`checkVisibility()` 为 false 时快捷键重开」两条分支测试。
- **审查记录的偏差与限制**（不改代码）：
  - 折叠途中再次打开时直接重建，不保留弹簧速度（有意为之，新的一次按当前页面重新定位）。
  - 打开期间页面状态不刷新：列表按打开时的 `state()` 计算。
  - 先关卡片再开指令台：若指令台因全屏或加载失败没有打开，卡片也已经被关掉。
  - 二级列表的占位复用灵岛的「这次用哪个引擎翻译」，与指令标题「切换翻译服务…」两种叫法并存。
  - 占位文案在 PR1 用「输入指令」：已在 PR3 更新为方案定稿的「输入指令，或输入要翻译的文字」。
  - 焦点交还到 iframe 内的元素时，keyup 落在 frame 里，顶层的 keyup 守卫会悬挂 1 s，这期间顶层同一个键的 keyup 可能被误吞。
  - halted 横条先打开、灵岛后展开时，一次 Esc 可能同时关掉两层（横条不持有焦点，Esc 由 window 监听；推测，未实测）。
- **已知限制**（未实测，留给手测）：
  - `showModal` 对话框：实现了「宿主挂进最上层模态对话框」，单测用替身验证挂载位置；无头 e2e 未验证真实焦点与点击，按方案手测，不可行时改为模态期间不打开。
  - 真实快捷键无法在 CDP 里按，e2e 用 `palette.toggle` 消息代替；三平台注册、升级用户能否拿到默认键、Gmail / GitHub / YouTube 捕获阶段截键，均待真机验收。
  - 网页在 window/document 捕获阶段注册的按键监听仍会先收到按键（方案「最脆弱的假设」第 1 条）。

## PR2 实施记录（#71，分支 `feat/m3c-palette-extras`）
- **范围**：决定 3 的两条后台窄消息、指令表的 `options.open`、列表行尾的实际快捷键。
- **代码**：
  - 新增 `src/lib/messaging/palette-handlers.ts`（`createPaletteHandlers`，依赖注入 `openOptionsPage` / `getAllCommands`，便于单测）；`background.ts` 只负责注册。`options.open` 调 `runtime.openOptionsPage()` 回 `null`；`shortcuts.get` 调 `commands.getAll()`，只取 `translate-page`、`translate-selection`、`open-palette`，缺失或未分配补空串。两条都要求 `sender.tab?.id` 存在且 `frameId === 0`，否则 `validation/invalid-payload`（同 `page.status`）；不读写存储。
  - `protocol.ts` 新增 `PaletteShortcuts` 与两条消息；`PaletteMessage` 白名单加入 `'options.open' | 'shortcuts.get'`。常驻层 `content.ts` 没有改动：通用 `send` 已能转发，只是类型变化。
  - 注册表新增 `options.open`（`when` 恒真、`rank` -1 排最后、英文别名 settings / options / preferences）；`CommandApi` 新增 `openSettings()`。
  - `palette.ts`：打开时在 `loadEngines()` 旁并行 `send('shortcuts.get')`，用 `epoch` 丢弃迟到结果，失败当作全空；`page.translate` 与 `page.restore` 两行的 `.kb` 显示 `translate-page` 的值，其余行与二级列表不显示；`openSettings()` 先 `close()`（照常把焦点和选区还给网页），再发 `options.open`，失败静默。
- **文案**：新增 1 条 `palette.openSettings`（zh_CN「打开设置」、en「Open Settings」、zh_TW「開啟設定」）。已有的 `popup.settings`「设置」、`popup.goSettings`「去设置」语义不同，没有复用。
- **体积**（gzip）：content 7.55 KB 不变；page-runtime 26.03 KB 不变；selection-runtime 18.19 KB 不变；palette-runtime 8.89 → 9.06 KB（预算 15）；background 57.59 → 57.78 KB（预算 60）。
- **测试**：单测 +17（1876 → 1893，文件 85 → 86）：后台处理函数 9（sender 校验 5 种、`options.open`、`shortcuts.get` 只回三个 name 与补空串）、注册表 1、指令台 7（快捷键填入两行、空串隐藏、请求失败仍打开、迟到结果被丢弃、「打开设置」关闭并发送、发送失败静默、halted 无指令）；已有的两处列表断言补上「打开设置」。e2e +2（67 → 69 通过，2 跳过不变）：「翻译此页」行的快捷键等于同一浏览器 `chrome.commands.getAll()` 里 `translate-page` 的值（为空串时断言不显示，不写死按键字符）；执行「打开设置」后出现 `options.html` 页面。先红后绿：去掉 sender 校验时后台测试 5 条失败，去掉 `shortcuts.get` 请求时指令台 2 条失败，e2e 在旧构建上两条失败。
- **实测**（e2e 观察）：macOS 上 `commands.getAll()` 返回 `⌃⇧A` 这样的符号写法，指令台原样显示。
- **与方案的偏差**：无。

## PR1/PR2 真机验收与补丁（#72，分支 `fix/palette-polish`）
- **验收结果**（用户真机，2026-11-23）：Gmail、Wikipedia、GitHub 页面的输入框里，Esc 关闭、焦点归还、打字不触发网页快捷键均正常；Mac 上 `⌃⇧K` 默认键绑定正常；PR2 的快捷键显示与「打开设置」正常。
- **发现的问题与修复**：
  - 「原 / 译 / 双」字形方框文字不居中：`.pf` 改为 flex 居中、`box-sizing:border-box`，字重 600。
  - 视觉检查补出 5 处：halted 横条文字折行溢出（`.hs` 单行省略）、长服务名挤没标题（`.tr`、`.nt` 限宽 45% 加省略号）、无图标服务的文字标签溢出（`.pi.pf` 宽度自适应、不换行）、行尾服务名与箭头、数字、快捷键的字号与间距（统一 12px，箭头贴近行尾，快捷键等宽数字）。
  - halted 横条改用已有文案 `popup.reloadTitle`（「需要刷新这个网页」），不再复用 `errors.network.pageUnreachable` 的长句，不新增 key；短文案不会被截断，悬停 `title` 一并删除。
  - 焦点在 Chrome 地址栏时按 `⌃⇧K`，指令台在页面上弹出，但键盘焦点留在地址栏，打字与 Esc 都进地址栏，指令台关不掉。现在 `toggle()` 打开前检查 `document.hasFocus()`，为假不打开（已打开时照常可关）。判断放在 `palette.ts` 的打开路径，没有动常驻层 bootstrap，content 体积不变；与划词卡片快捷键的 `hasFocus` 判断一致。
- **测试**：单测 +8（1893 → 1901，文件 86 → 87）：指令台 3（无焦点不打开、焦点回到页面后可打开、已打开时无焦点仍可关闭），新增 `styles.test.ts` 5（字形方框居中与字重、文字标签自适应不换行、行尾文字限宽省略、halted 横条单行省略、行尾字号）；halted 文案断言改为「需要刷新这个网页」。happy-dom 不计算布局，样式只能断言规则本身，真实排版靠真机目测。e2e 在 `harness.ts` 的 `openPage` 里开启 `Emulation.setFocusEmulationEnabled`（测试窗口没有操作系统焦点，`document.hasFocus()` 为假会让指令台打不开），e2e 仍是 69 通过 2 跳过。
- **体积**（gzip）：content 7.55 KB 不变；page-runtime 26.03 KB 不变；palette-runtime 9.06 → 9.12 KB。
- **补丁验收**（用户真机，2026-11-23，#72 合并后）：焦点在地址栏时按 `⌃⇧K` 不弹出，点回页面后正常打开；「原 / 译」字形方框文字居中。
- **已知限制**：
  - 二级列表窄屏下英文 placeholder 被裁，不加省略号：Chrome 不给有焦点的 input 加省略号。
  - 未就绪服务的品牌色图标 50% 不透明度偏暗，与灵岛一致，不改。
  - Windows / Linux 上 `Alt+Shift+K` 与浏览器 accesskey 是否冲突仍未验证。

## PR6 实施记录（#74，分支 `feat/m3c-isle-entry`）
- **范围**：拆分表第 6 行。实施前另定 7 条细则（定位不加接口、⌘ 按钮、接线、文案、互不误伤、焦点、体积），按细则实现。#72 合并后的补丁验收已记在上一节。
- **代码**：
  - 灵岛（`isle/isle.ts`）：工具栏在引擎按钮之后加 `.ib[data-act="palette"]`，14 格线条 ⌘ 图标，笔画同模式图标（1.5、圆头），不加分隔线。按钮加入 `renderState` 的 title 循环、悬停提示的监听数组与 `measureSpots`。`act('palette')` 先 `publishRect()` 再调 `deps.openPalette()`。`open()` 每次展开读一次 `deps.paletteShortcut()`，把 `aria-label` 写成 `isle.palette`（「指令台（⌃⇧K）」），空串时用 `palette.label`（「指令台」）；侧边停靠的 title 与底部停靠的提示都跟着 `aria-label` 走。指令台开着时（`et-palette[data-open]`，判断方式见审查修复 S2、S3，模态对话框里的宿主也认），悬停意图的离开收起与外部按下都不收起灵岛；Esc 让步改用同一个判断。指令台关闭后，下一次指针移动照常判断离开。
  - 几何（`isle/geometry.ts`）：`ISLE_LENGTH` 148 → 186，`ISLE_LENGTH_RETRY` 186 → 224（多一个 32px 按钮和 6px 间距）。
  - 指令台（`palette/palette.ts`、`palette/place.ts`）：不加接口。打开时、每次 `resize()` 时以及打开期间 `data-et-rect` 变化时（审查修复 S6），读 `<html>` 直接子元素 `ET-ISLE` 的 `data-et-rect`，写法同 `card.ts` 的 `readIsleRect`。`placePanel` 新增可选 `anchor`（纯函数）：right 停靠时在灵岛左侧 8px、顶边对齐；left 停靠时在右侧 8px、顶边对齐；bottom 停靠时在上方 8px、右端对齐；最后夹进视口，距边至少 16px。拉出起点：侧边停靠 W=0、H=灵岛高；底部停靠 W=灵岛宽、H=0，锚在右下角。收起时折回同一个起点。底部贴灵岛时，内容淡入按高度的生长比例计算。没有 `ET-ISLE` 或它没有面积时，保持原来的零层逻辑。`onPointerDownOutside` 把 `composedPath` 里的灵岛宿主（同样只认 `<html>` 的直接子元素）当作内部，不关闭。
  - 接线：`PageRuntimeDeps` 新增 `openPalette(): void` 与 `paletteShortcut(): Promise<string>`，`IsleOptions.deps` 的 Pick 同步更新。bootstrap 把 `palette.toggle` 的处理主体抽成 `togglePalette()`，依次做失联判断、关卡片与小点、加载 palette、toggle；消息处理和借给 page runtime 的 `openPalette` 共用这个函数（page 的 lazy 用闭包延迟引用后声明的 palette，`openPalette` 吞掉拒绝）。`BootstrapDeps.runtime` 改为 `Omit<PageRuntimeDeps, 'openPalette'>`。`content.ts` 的 `paletteShortcut` 用现成 `send('shortcuts.get')` 取 `open-palette`，失败返回 `''`。`PaletteMessage` 白名单没有改动。
- **文案**：新增 1 条 `isle.palette`（带 `$1`）：zh_CN「指令台（$1）」、en「Command palette ($1)」、zh_TW「指令台（$1）」。
- **再点 ⌘**：走同一个 `toggle()` 关闭，和再按一次快捷键一样把焦点与选区还给打开前的位置。按 ⌘ 打开时焦点本来就没离开网页（灵岛按钮 `keepFocus`），所以还焦点不会跳到别处。
- **焦点（细则 6）**：`toggle()` 里的 `doc.hasFocus()` 检查保留，⌘ 路径没有跳过它。依据有两条。一是原理：在网页内容区按下鼠标时，浏览器先把焦点交给页面，再派发 mousedown；⌘ 在 click 之后才经 bootstrap 异步调到 `toggle()`。二是 e2e 实测（临时脚本，未入库）：关掉焦点模拟后，新页面的 `document.hasFocus()` 为 false，CDP 发出一次真实输入后变为 true，⌘ 能正常打开指令台。无头窗口没有操作系统焦点，所以「焦点在地址栏时直接点 ⌘」只能留给真机验收。
- **与方案的偏差**：
  - 用快捷键打开时不自动展开灵岛。灵岛缩成小点时，`data-et-rect` 仍是展开后的工具栏位置，指令台贴着这个位置展开。
  - 「打开期间状态不刷新」（PR1 已记录）：点灵岛的其他按钮（切换模式、重试、引擎列表）会先关闭指令台（审查 R1），所以只剩指令台开着时用快捷键（如 Alt+A 整页翻译）切换翻译时才会出现。
  - 方案拆分表写的是 `PageRuntimeDeps.openPalette` 与 `isleRect`。按细则 1 没有加 `isleRect`，改为读宿主上已有的 `data-et-rect`。
  - 「失联后 ⌘ 隐藏」不需要额外代码：会话 halted 时 `isActive` 为假，整个灵岛退场，⌘ 随之消失。
  - 灵岛只在静止时写 `data-et-rect`。e2e 发现刚开始整页翻译、灵岛还没静止时点 ⌘，指令台读不到矩形，落回零层位置。因此点 ⌘ 时先按目标外形写一次（`publishRect` 用的是弹簧目标值，动画中途也准确），仍然只是一次属性写入。
  - 铰链落在指令台朝灵岛的那条边上，距灵岛内侧边 8px 间隔，没有贴住灵岛的边。
- **体积**（gzip，含审查修复）：content 7.55 → 7.60 KB（7728 → 7784 B，预算 7.75 KB，余约 0.15 KB）；page-runtime 26.03 → 26.33 KB（含第 3 轮小修）；palette-runtime 9.12 → 9.54 KB（9772 B）；selection-runtime 18.19 KB 不变。保留了 `paletteShortcut`。
- **测试**：单测 +22（1901 → 1923，文件数 87 不变）：
  - `place.test.ts` 4 条：三种停靠的贴灵岛位置与夹边。
  - `palette.test.ts` 7 条：右、左、底三种停靠的落位与拉出起点；底部停靠按高度淡入，并折回灵岛宽度；无灵岛时保持原逻辑；忽略无面积的灵岛和 body 里的仿冒宿主；resize 时跟随灵岛；按在灵岛上不关闭，按在仿冒宿主上关闭。
  - `isle.test.ts` 8 条：按钮位置与图标、点击调 `openPalette`、动画中途点击先写 `data-et-rect`、有无快捷键两种 `aria-label` 并在每次展开时重读、底部停靠的提示、指令台开着时离开或外部按下都不收起而关掉后恢复、关掉后外部按下照常收起、英文文案。
  - `bootstrap.test.ts` 3 条：`openPalette` 与 `palette.toggle` 行为一致（关卡片与小点、只加载一次、共用同一个指令台）、失联时不加载也不抛错、加载失败被吞掉。
  - 几何常量相关：`geometry.test.ts`、`isle.test.ts`（底部停靠尺寸、提示位置）、`card.test.ts`（灵岛避让的 `data-et-rect` 夹具改为 40×186）同步更新。
  - 先红后绿：换回改动前的 `palette.ts`，新增用例中有 5 条失败；换回改动前的 `isle.ts`，有 7 条失败。
  - e2e：`palette.e2e.test.ts` +1（69 → 70 通过，2 跳过不变）。整页翻译后点小点展开灵岛，真实点击 ⌘：指令台打开，焦点在输入框；指令台右边缘距灵岛左边缘 8px，顶边与灵岛对齐，容差 3px。在指令台里真实点击后，灵岛仍然展开。再点 ⌘，指令台关闭。
- **审查修复**（check skill，两位 Opus 审查者，无阻断）：
  - R1：`act()` 里只要不是 ⌘ 且指令台开着，就先调 `deps.openPalette()`（toggle 关闭并交还焦点），再执行原动作。指令台不再盖住引擎列表，列表状态也不会过期。
  - S1：引擎列表展开时点 ⌘，先 `setView('isle')` 再 `publishRect()`，发布的是工具栏的矩形，列表同时收起。
  - S2：`paletteOpen()` 改为遍历在 `createIsle` 里缓存的 `getElementsByTagName('et-palette')` 动态集合，不再每次指针移动都对全文档 querySelector。
  - S3：`paletteOpen()` 只认合法且可见的宿主：父节点是 `<html>`，或是 `:modal` 的 `dialog`；并且 `isConnected`、`checkVisibility?.() !== false`。网页伪造的宿主、随对话框一起隐藏的宿主都不会把灵岛钉住。
  - S4：指令台开着时在网页别处按下，`onPointerDownOutside` 用 `setTimeout(…, 0)` 在事件派发结束后复查一次，指令台因这次按下关闭了就收起灵岛；定时器在 `unlisten` 里清掉（unmount 与 destroy 都会走到）。
  - S5：`readIsle()` 要求四个有限数，并把 x/y/w/h 夹到视口内，防止 `1e308` 一类的值让弹簧溢出成 NaN、rAF 空转。`card.ts` 不动（selection-runtime 的预算）。
  - S6：指令台打开期间用 MutationObserver 观察 `<html>` 的子元素和当前 `ET-ISLE` 的 `data-et-rect`，有变化就重新定位；关闭与 dispose 时断开。灵岛退场（矩形消失）时按零层位置处理：与「打开时没有灵岛」一致，弹簧平滑移过去；保持原位会让指令台悬在一个已经不存在的东西旁边。灵岛再出现时又贴回去。
  - S7：e2e 不再读 `data-et-rect`，改为量灵岛 Shadow 里 `.bar` 的 `getBoundingClientRect`，比较 8 px 间距与顶边对齐。
  - S8：「动画中途点 ⌘」的单测改为悬停展开、未静止时点击（原先在 dot 视图下用程序点击，真实环境点不到），并断言 Y 取弹簧目标值（`768 × 0.6 − 93`）。
  - 审查修复单测 +10（1923 → 1933）：`isle.test.ts` +6（列表里点 ⌘、其他按钮先关指令台、外部按下关指令台后灵岛随之收起、复查定时器随灵岛清掉、指针移动不查询文档、伪造与隐藏的宿主不钉住灵岛），`palette.test.ts` +4（夹值、非法矩形、打开期间跟随灵岛变长/离开/出现、关闭与 dispose 时断开观察）；改写 1 条（S8），模态对话框用例补上 `open` 与 `:modal` 替身。先红后绿：换回修复前的 `isle.ts` 有 4 条失败（S2 用例另用「每次 querySelector」的替身验证为失败），换回修复前的 `palette.ts` 有 3 条失败；其余为回归保护。e2e 仍 70 通过 2 跳过。
  - 第 2 轮增量审查（Opus，通过，无阻断与重要项）后的小修：点小点展开灵岛时不再关闭指令台（与悬停展开一致，`act()` 排除 `dot`）；`paletteOpen()` 先查 `<html>` 的直接子元素，找不到才遍历动态集合找模态对话框里的宿主；其他按钮先关指令台的用例补上调用顺序断言。单测 +1（1933 → 1934），新用例先红后绿。
- **已知限制**：
  - 视口很窄时，指令台可能整个盖住灵岛，⌘ 点不到（Esc 和点别处仍能关闭）。
  - 视口高度小于约 218 px（出现重试按钮时小于约 256 px）时，⌘ 会溢出灵岛外壳：灵岛长度被夹到视口内，按钮列没有跟着收。
  - 扩展已失联、但会话尚未 halted 的窗口期内，点 ⌘ 没有反应，与快捷键路径一致（`togglePalette` 先做失联判断，不加载）。
  - （已修复，#80）原记录：指令台打开期间切换停靠位置时，灵岛换到新边，指令台仍按打开时读到的停靠方向贴放（指令台不订阅配置），关掉重开即恢复。真机验收发现此时指令台被夹到视口边上，盖住新边上缩成小点的灵岛。现在灵岛在 `publishRect()` 写 `data-et-rect` 的同时写 `data-et-dock`（`left` / `right` / `bottom`），指令台读矩形时一并读它（只认这三个值，网页乱写的忽略），打开期间的 MutationObserver 也观察它，于是按新停靠方向贴在灵岛旁；配置里的停靠方向只在没有灵岛时兜底。灵岛为换边收起后，指令台开着就直接长回展开的工具栏（`setView('isle')`），不再只长回小点；中途又改回原边时同样处理。
  - 「焦点在地址栏时点 ⌘」与三种停靠的真实观感待真机验收。

## PR3 实施记录（#77，分支 `feat/m3c-quick-translate`）
- **范围**：拆分表第 3 行与「输入语义」一节：输入语义、方向反转（决定 7）、流式结果区、复制、过长与错误提示、列表脚注；顺带修过滤高亮的下标错位。视觉按 Design 原型 PaletteM3c 画板的结果态与脚注定稿值。
- **代码**：
  - `palette/palette.ts`：
    - 输入语义：空输入列全部指令并显示脚注；以 `/` 开头只过滤（中文输入法打出的 `／`、`、` 视为同一个前缀，与 `normalizeQuery` 共用 `registry.ts` 的 `COMMAND_PREFIX`）；其他输入时列表第一行是「翻译“…”」（引号内文字单独截断，结尾引号保留），下面是匹配到的指令。Enter 在没有用 ↑↓ 移过高亮时永远执行翻译；用 ↓ 选中指令后 Enter 执行该指令。有输入、且没按过 ↑↓ 时，列表带 `data-hover`，指针悬停只显示比高亮淡一档的底色（`color-mix` 50%，只在这一状态下有），不改高亮和 `aria-activedescendant`，读屏听到的就是 Enter 会执行的那一行；其他状态下悬停直接移动高亮，不另画底色，所以不会同时出现两行高亮。点击翻译行以外的行后，Enter 跟随点击（与按过 ↑↓ 相同）。输入法组合期间沿用 `keys.ts` 的让步。
    - 翻译：自建 `createCardRequests`（2000 字上限、SW 重启重试一次、迟到帧丢弃），请求 `stream: true`、`force: true`，方向反转时带 `target`。超过 2000 字直接显示指令台自己的过长提示，不做检测也不发请求。同一段文字再按 Enter 不重复请求，出错后再按 Enter 重试。
    - 方向反转：纯函数 `quickDirection(from, target, ui)`。输入是目标语言时译成英文；目标是英文时译成浏览器界面语言；界面语言也是英文时显示「已经是目标语言」，不发请求。`detectLanguage` 失败（含同步抛出）或判为不可靠时，用 `lib/languages.ts` 的 `isTargetScript` 按书写系统兜底，同一书写系统就当作目标语言：有假名且没有谚文算日文；谚文占字母过半算韩文；汉字占字母过半时，目标是简体中文、繁体中文或日文都算同一书写系统；只有拉丁字母时，只在目标是英文时算同一书写系统。检测可靠、但检测到的是不支持的语言（如法语）时不兜底，按原目标语言翻译。读不到配置时按原目标语言翻译。
    - 结果区在输入行与列表之间：方向行（语言名用 `languages.ts` 的自称，检测不到时用 `common.autoDetect`）、可选中的译文、流式光标、最大 168px 内部滚动并在下方有内容时加 22px 渐隐、`aria-live=polite`（流式期间 `aria-busy=true`）。流式增量用同一个 Text 节点 `appendData` 追加，遇到 reset 或最终文本不是延续时才整体替换；「是否贴底」在追加之前判断，所以一次长出超过 24px 也跟随到底，读者往上翻时不拉回。请求进行中输入行的琥珀点外加 1.5px 旋转弧。输入改变（去掉首尾空白后与已发送的文字不同）、进入引擎列表或关闭时，清掉结果并取消在途请求；检测结果迟到也丢弃。结果到达、列表重建时，高亮按行的身份（指令 id、引擎 id、翻译行）找回，不按下标。
    - 复制：「复制译文」只在有译文时出现，排在翻译行之后的第一位（↓ 再 Enter）。用剪贴板 API，失败时在 Shadow 里用 textarea + `execCommand('copy')` 回退，焦点回到输入框；回退前核对译文与指令台仍是同一次，关闭后重开不会把旧译文复制进去。成功后该行约 1.5 s 显示对勾（`--et-color-isle-ok`）和「已复制」，指令台保持打开；关闭再打开后不残留。
    - 译文可以用指针选中：译文区 `tabindex=-1`，按下时不拦默认动作，焦点留在指令台内。译文区有焦点时：可打印字符（含输入法开始组合）、Enter、Esc、Tab、↑↓ 交回输入框处理；Option（macOS）与 AltGr（Windows 上表现为 Ctrl+Alt）组合出的字符、死键也交回输入框；Shift+方向键、PageUp/PageDown、空格、Home/End 与 ⌘ / Ctrl 快捷键（复制等）留在原处，用来扩展选区和滚动；⌘A / Ctrl+A 只选中译文（`selectAllChildren`）。
  - `palette/registry.ts`：`PaletteContext` 新增 `quick`（「最近一次快速翻译的结果」，决定 2）；新增指令 `quick.copy`（`sticky`：有结果时无论查询都排第一；`stays`：执行后不关闭）；`CommandApi` 新增 `copy()`；新增 `COMMAND_PREFIX`。新增纯函数 `matchRange(label, query)`：逐字符转小写并记下原串下标，在原串上切高亮，修掉「İ」这类转小写后变长的字符导致的错位。
  - `lib/languages.ts`：新增 `isTargetScript`（复用已有的假名、谚文、字母正则；常驻层没有用到，tree-shaking 后 content 体积不变）。
  - `selection/request.ts`：`TranslateArgs` 新增可选 `target`；`reliableLanguage` 从 `card.ts` 移到这里，卡片与指令台共用。
  - `entrypoints/palette-runtime.ts`：自建 Port（写法同 `selection-runtime.ts`，首次请求时才连接），借入 `async (text) => browser.i18n.detectLanguage(text)`（同步抛出也变成 reject）。
  - 常驻层（`content.ts`、bootstrap）与 `runtime-contract.ts` 都没有改动。
- **语言检测放在 palette-runtime**：`check:build` 对按需模块只禁 `runtime.id`、`getURL` 与扩展地址，允许经 WXT 的 `browser` 调用 `i18n.detectLanguage`（page-runtime 已有同样写法）。所以没有经 deps 借用，content 体积不变。界面语言用 `lib/languages.ts` 的 `browserUiLanguage()`（`i18n.getUILanguage`），不是扩展加载的 locale 文件。
- **文案**：新增 4 条 `palette.translateText`（带 `$1`）、`palette.alreadyTarget`、`palette.slashHint`、`palette.tooLong`（带 `$1`，2026-11-24 用户定稿：「文字太长（超过 $1 字），请删减后再翻译。」）；改 1 条 `palette.placeholder`。复用 `card.copy`「复制译文」、`card.copied`「已复制」、`card.unchanged`、`common.autoDetect`；错误文案用后台附带的 `userMessage`（`error-text.ts`）。zh_TW 的翻译行用「翻譯「$1」」。
- **已知行为**：快速翻译用设置里的默认引擎，与划词卡片一致，不跟随本页会话的引擎（用户 2026-11-24 确认，代码不改）。
- **体积**（gzip）：content 7.60 KB 不变；page-runtime 26.45 KB 不变；selection-runtime 18.19 → 18.20 KB（`target` 透传）；palette-runtime 9.54 → 14.26 KB（当前预算 15）。其中 Port 客户端约 1.0 KB，其余是请求层、语言表、书写系统兜底、结果区与样式。比方案估算的 +2.5 KB 多约 2.2 KB；用户已批准 PR4 合并时把预算提到 18 KB（见「体积」一节）。
- **测试**：单测 +64（1957 → 2021，文件数 87 不变）：
  - `palette.test.ts` +44：输入语义 10（空输入与脚注、`/` 只过滤不发请求、`／` 与 `、` 前缀、普通输入首行翻译并 Enter 翻译、↓ 选指令再 Enter、有输入时悬停不移动高亮、`data-hover` 随 ↑↓ 与输入切换、点击其他行后 Enter 跟随、输入法组合期间 Enter、长文字只截断引号内）；方向 12（译入目标、目标语言反转为英文、英文目标反转为界面语言、界面也是英文时提示且不发请求、检测失败与不可靠时汉字兜底为英文、其他书写系统不兜底、短「你好」、假名、谚文、拉丁字母只在英文目标时兜底、可靠检测到法语不兜底、`detectLanguage` 同步抛出）；结果 15（流式与光标与旋转弧、同一 Text 节点追加且一次长出超过 24px 仍跟随、往上翻时不拉回、结果到达时高亮跟着行走、同一文字不重复请求且出错后重试、溢出渐隐、输入变化取消请求并丢弃迟到帧、检测迟到不发请求、过长、错误用 `userMessage`、译文区可选中、译文区按键分流、Option / AltGr / 死键交回输入框而 ⌘C / Ctrl+C 留下、⌘A 只选译文、关闭取消请求）；复制 6（只在有结果时出现且排第一、↓ Enter 复制并约 1.5 s 后恢复、剪贴板失败回退 `execCommand`、两种方式都失败时不显示「已复制」、关闭重开后迟到的失败不回退复制、「已复制」不残留）；İ 高亮 1。
  - `registry.test.ts` +3（快速翻译之后的情境、复制指令标题、`matchRange`），并补上 `copy` 的调用断言与 `／`、`、` 前缀断言；`request.test.ts` +2（`target` 透传、`reliableLanguage`）；`styles.test.ts` +2（结果区、脚注、翻译行截断；只在 `.ls[data-hover]` 下有较淡的悬停底色）；`languages.test.ts` +13（`isTargetScript` 表驱动）。
  - 已有用例中按普通文字过滤再 Enter 的，改为 `/` 前缀（Enter 现在翻译文字）；占位断言改为新文案。happy-dom 没有 `document.execCommand`，复制回退用例在每条里定义、`afterEach` 删除。
  - 先红后绿：首轮实现前 `palette.test.ts` 新增 24 条中 21 条失败、`registry.test.ts` 4 条失败。审查修复前新增与改写的用例中 15 条失败（`normalizeQuery` 前缀、全角前缀、悬停、汉字兜底、「你好」、假名、谚文、拉丁、同步抛出、Text 节点追加、高亮跟行、过长文案、译文区按键分流、⌘A、重开后迟到失败）；另有 5 条是旧实现本来就满足的回归保护（其他书写系统不兜底、法语不兜底、往上翻不拉回、同一文字不重复请求与出错重试、「已复制」不残留）。`request`、`styles`、`languages` 与首轮译文区 Esc 用例是实现后补的。
  - e2e：`palette.e2e.test.ts` +4（70 → 74 通过，2 跳过不变）：英文句子 Enter 后，等到服务端收到这一个请求、看到旋转弧再放行（`try/finally` 保证放行），结果区出现 mock 译文，请求的 `tl` 为 `zh-CN`，方向行「English→简体中文」，「复制译文」排在翻译行之后；中文句子的请求 `tl` 为 `en`，方向行「简体中文→English」；`/hello world` Enter 不发任何请求；复制：先在内容脚本的隔离世界里把 `navigator.clipboard.writeText` 换成记录函数，↓ Enter 后断言写入的正是 mock 译文，该行显示「已复制」并恢复。harness 的 `google` 记录新增 `targets`，与 `texts` 按同一下标对齐（每个 `q` 记一次 `tl`）。已有的「只看」用例改为 ↓ 再 Enter，「打开设置」用例改为输入 `/设置`。
- **审查修复**（check skill，两位 Opus 审查者，无阻断）：I1 短输入的书写系统兜底；I2 `／`、`、` 前缀；I3 文档写成终态；S1 `detectLanguage` 同步抛出；S2 高亮按行身份保持；S3 有输入时悬停不改高亮；S4 译文区按键分流与 ⌘A；S5 流式用同一 Text 节点追加、贴底判断前移；S6 回退复制前核对；S7 测试不再直接改写 `document.execCommand`，补重复 Enter、出错重试、「已复制」不残留；S8 e2e 的 `tl` 按 `q` 对齐、放行前等请求到达、读到真实写入内容；用户决定新增 `palette.tooLong`、快速翻译用默认引擎、预算 PR4 提到 18 KB。第 3 轮（增量审查，无阻断）：R1 悬停底色只在「悬停不移动高亮」的状态下启用（`.ls[data-hover]`），并比高亮淡一档，消除两行同时高亮；S-a 点击翻译行以外的行后 Enter 跟随点击；S-b 译文区把 Option / AltGr 组合出的字符与死键交回输入框；S-c 三份 locale 中 `alreadyTarget` 的注释移到该行正上方。第 3 轮单测 +3（2018 → 2021），实现前 4 条失败（含改写的样式断言），locale 注释的位置没有用例可测。
- **与方案的偏差**：
  - 决定 7 写的是用「bootstrap 借出的 `detectLanguage`」；实际在 palette-runtime 里直接调 `browser.i18n.detectLanguage`，理由见上，常驻层零改动。
  - 快速翻译用设置里的默认引擎，不跟随本页会话的引擎（见「已知行为」）。
  - 「Enter 永远执行翻译」落地为：只要没有用 ↑↓ 移过高亮，Enter 就翻译；这期间指针悬停只显示较淡的底色，不移动高亮；点击其他行后 Enter 跟随点击。
  - 「复制译文排第一」指排在指令里的第一位，翻译行仍固定在列表第一行（「输入语义」一节写的是「按 ↓ 再按 Enter 即可复制」）。
  - 过长提示没有复用卡片文案（卡片的写的是「选中的文字」），新增了指令台专用的 `palette.tooLong`。
  - mock 引擎（Google）不分段返回，e2e 只能验证「请求进行中 → 整段出现」，逐段流式与光标由单测覆盖。
- **已知限制**：
  - 短输入：Chrome 对很短的文字（如「你好」）常判为不可靠，现在按书写系统兜底（规则见上）。兜底分不出同一书写系统里的不同语言：日文目标下输入纯汉字的中文、英文目标下输入其他拉丁字母语言的短词（检测不可靠时），都会被当作目标语言而反向翻译；方向行此时显示「自动检测」。
  - 中文输入法下，在译文区按下的第一个键可能以原始字母落进输入框（焦点在 keydown 时才交回输入框，输入法还没接手）。
  - 在译文区按可打印键时，依赖「keydown 期间把焦点移回输入框，字符落进输入框」的浏览器行为，单测只覆盖焦点交回。
  - 翻译行引号内文字被截断时，省略号与结尾引号之间可能留出不到一个字宽的空隙（`text-overflow` 按整字裁切）。
  - 真实剪贴板（系统剪贴板）的内容与回退路径未在 e2e 中验证：e2e 记录的是 `writeText` 收到的文字，待真机验收。

## PR4 实施记录（#78，分支 `feat/m3c-region-translate`）
- **范围**：拆分表第 4 行与「区域选择器」一节的 `translate` 部分：区域选择器、拦截、2 万字上限、`region('translate')`、`ET-PICK` 及其 DOM 约定。视觉按 Design 原型 PaletteM3c 画板第 5、5b 号定稿值。`region('exclude')` 留给 PR5。
- **代码**：
  - `palette/pick.ts`（新增）：选择器本体，由指令台创建并持有。
    - 宿主 `ET-PICK`：closed shadow（`env.shadowMode ?? 'closed'`），挂法、主题探测与指令台相同（有模态对话框时挂进该对话框，`probeTheme` 取提示条位置），材质只引用 tokens-isle.css。shadow 里有高亮框 `.bx`、提示条 `.hn`（`role="status"`）、选择期间持有焦点的隐藏元素（`tabindex=-1`、`role="application"`、`aria-label` 为指令标题，不在选择期间时设 `hidden`，读屏浏览模式里不会留下一个「应用程序」节点）和一个读屏播报区。
    - 进入：沿视口竖直中线依次在 50%、40%、60%、30%、70% 高度取点，取到第一个候选为止；都没有时提示条照常显示，Enter 无效。焦点移到隐藏元素上。结束（确认、取消、右键、`pagehide`、被打断）时隐藏框和提示条，`restoreFocus` 还给指令台打开时保存的焦点。
    - 拦截：选择期间在 window 捕获阶段注册，只处理 `isTrusted` 事件。`keydown`/`keyup` 一律 `stopImmediatePropagation`，不带 ⌘ / Ctrl / Alt 的再 `preventDefault`；↑ 扩大、↓ 缩小、Enter 确认（以上不带修饰键）、Esc 取消；按住不放的 Enter、Esc（`event.repeat`）不再生效，按住的 ↑↓ 照常连续扩缩。`pointerdown`、`pointerup`、`mousedown`、`mouseup`、`click`、`dblclick`、`auxclick`、`contextmenu` 与悬停类的 `pointerover`/`mouseover`/`pointerenter`/`mouseenter`/`pointerout`/`mouseout`/`pointerleave`/`mouseleave` 一律 `preventDefault` + `stopImmediatePropagation`（不冒泡的事件也经过 window 的捕获阶段）。悬停跟踪用 window 捕获阶段的 passive `pointermove`，不拦截。由按键结束时，该键的 keyup 交给指令台已有的 `swallowKeyUp` 拦下；由点击确认或右键取消结束时，之后 500 ms 内在 window 捕获阶段继续吞掉按压类事件（`pointerdown` 到 `auxclick` 七种），同一手势的后续部分（双击的第二击、右键取消后漏出的 `mouseup`/`auxclick`）落不到网页上；落在自家宿主上的按压（指令台、灵岛；closed shadow 里的目标在 window 上被重定向为宿主）放行，开始新一轮选择时守卫立即撤掉。
    - 点击：`detail >= 2` 的 click 只吞不确认；其余左键 click 取点击位置的候选：落在当前框内（含 ↑ 扩大后）确认当前框，落在别的块上就切到该块并确认它，没有候选时只吞不确认。
    - 候选块：`elementsFromPoint` 取第一个不属于插件宿主的元素（`isOwnNode`），`et-tr` 归到它所在的原文元素；从该元素到 body 的祖先链上有 `isSkipped` 命中（含 `protectedAncestor` 的全部规则）时无候选；再向上找最近的块级祖先（`isInlineElement` 取反，每次进入选择新建一个 `createStyleReader`），`body`/`html` 不算。
    - 扩缩：↑ 换成父级块并压栈，到 body 的直接子级为止；↓ 出栈，栈空时无操作。指针换到别的候选时清栈；指针在「它选中的那块」里移动不清栈（比较的是指针选中的块，不是 ↑ 之后的块）。
    - 80 ms 稳定窗：新候选先不切换，到期后用指针最新位置再取一次，仍是同一候选才切换。
    - 上限：`sourceLength(块) > HOLD_BLOCK_CHARS` 时框加 `data-over`（珊瑚色），提示条换成「区域太大，可直接翻译此页 · ↓ 缩小 · Esc 取消」，Enter 与点击确认无效。提示条内容只在正常态与超限态之间切换时重建（它是 `role="status"`，重建会被读出）。
    - 框位置：按候选 `getBoundingClientRect()` 向外扩 4px；换块时带 120 ms 过渡（`data-t`），滚动、resize 时在 rAF 里重算且不带过渡；候选已离开文档就清掉高亮与栈。
    - 挂载检查（`mounted()`，rAF 重算、每次按键、每次按压时都做）：`parent()` 变了就把宿主挂过去并重新聚焦——模态对话框打开时挂进去，被脚本关掉的对话框已不算 `:modal`，`parent()` 回到 `<html>`，宿主随之挂回；宿主仍不可见（`<html>` 或对话框本身被设成 `display:none`，`checkVisibility()` 为 false）就结束选择，这次按键或按压交还网页，不再看不见却吞掉所有输入。`prefers-reduced-motion` 下无过渡，打印时隐藏。
    - 确认：结束选择、还焦点，再调用 `translate(root)`（即 `deps.page.region('translate', root)`）。每次进入、确认、取消都给序号加一；返回 true（确实有单元加入翻译）且序号仍是这次确认的，才在播报区写「已翻译该区域」，5 秒后清空。宿主在第一次进入时创建，之后留在页面上复用，播报不会因宿主移除而丢失；下次进入时清空播报区。
  - `palette/palette.ts`：创建选择器（借出 `raf`、`matchMedia`、`elementsFromPoint`、`isTrusted`、模态对话框查找与 `swallowKeyUp`）。`CommandApi.pickRegion()`：先取出打开时保存的焦点，`close(false)`（不还焦点），再 `picker.start(焦点)`。`toggle()` 先 `picker.cancel()`（还焦点）再按原逻辑打开或关闭，所以选择期间按 ⌃⇧K 是「取消选择 + 打开指令台」；`close()`（划词卡片打开、失联时 bootstrap 会调）与 `dispose()` 也先结束选择。`HOST_STYLE` 与样式表挂载函数移到 `styles.ts`，两个宿主共用。指令行图标：选区四角（`PATH.region`）。
  - `palette/registry.ts`：新增指令 `region.translate`（标题「选择要翻译的区域」，`when` 为 `canTranslate`，英文别名 `region`、`area`、`section`、`pick`），表中位置在 `engine.switch` 之后、`options.open` 之前。
  - `palette/styles.ts`：新增 `PICK_CSS`（画板 5、5b 定稿值）、`HOST_STYLE`、`adoptSheet`。
  - `dom-rules.ts`：新增 `PICK_TAG = 'ET-PICK'`，加进 `HOST_TAGS` 与 `SKIP_TAGS`；新增 `HOLD_BLOCK_CHARS`（2 万，原在 `session.ts`）与 `sourceLength(el)`（`textContent` 长度减去其中 `et-tr` 的长度），session 的 `holdBlock` 与选择器共用。`selection/watch.ts` 的 `isOwnNode` 走 `HOST_TAGS`，自动认 `ET-PICK`（只改了注释）。
  - `session.ts`：
    - `PageSession.region(kind, root): Promise<boolean>`，返回本次是否有单元加入翻译。halted、整页会话进行中、`root` 是 body 或不在 body 内、`sourceLength(root)` 超上限时返回 false。开头刷新 `readStyle`（与选择器的块级判断一致，`rescan` 的 `blockOf` 不会越过 `root`）。空闲时建立局部会话：`begin({}, true)` 在第一个 `await` 之前同步自增 epoch，调用后立即记下这个 epoch 作为「本次的会话」；`await` 回来后 epoch 变了（被停止、被别处新建）、会话已不是局部（被「翻译此页」长成整页）或没有 renderer 时返回 false，不碰别人的会话。`rescan([root])` 后再按同样条件检查一次。随后对 `root.contains(unit.root)` 的单元：删掉它在 `excluded` 里的记录；失败的 `retry`；其余 `want(unit)`（不传 `chosen`，单行锁定的段沿用整页扫描规则不翻译），进入翻译且在视口内的立即显示加载点；`want` 命中缓存直接进入渲染队列的也算加入。一个都没加入时返回 false，若会话是本次新建的就 `stop()`（同一个同步段里刚检查过所有权）；否则 `scheduleFlush(true)`、`report()`，返回 true。
    - `toggleAt`：开头刷新 `readStyle`；新建局部会话时同样在 `begin` 调用后立即记下 epoch，`await` 回来 epoch 变了就返回；「新建却没找到单元就 `stop()`」加上 `scope === 'units'` 条件，不会停掉已被「翻译此页」长成整页的会话。
    - `scanLoading`：局部会话（按住与区域）没有视口观察，加载点只按真实视口判断（`scope === 'units' || visibleRoots.has(unit.root)`，再加 `inView`）。区域里视口外的段滚进视口后会出现加载点，滚出后消失、滚回再现；按住的段同样受益。
  - `runtime-contract.ts`：新增 `PaletteActions extends PageActions`，多一个 `region(kind: 'translate', root: Element): Promise<boolean>`；`PaletteRuntimeDeps.page` 改用它。`PageActions` 仍是 6 个动作。
  - `bootstrap.ts`：`paletteActions = { ...actions, region }`，`region` 用 `load()` 加载 page-runtime，session 已 halted 时返回 false。`page.${name}` 消息循环仍只遍历 `actions`，没有 `page.region` 消息。
  - `scripts/check-size.mjs`：palette-runtime 预算 15 → 18 KB（2026-11-24 用户批准，见「体积」一节）。
- **文案**（三种语言同步）：`palette.regionTranslate`「选择要翻译的区域」；`palette.pick.expand`「扩大」、`.shrink`「缩小」、`.confirm`「确认」、`.cancel`「取消」、`.tooLarge`「区域太大，可直接翻译此页」、`.done`「已翻译该区域」。英文为 Select an area to translate / Expand / Shrink / Confirm / Cancel / Area too large. Translate the whole page instead / Area translated；繁体为 選擇要翻譯的區域 / 擴大 / 縮小 / 確認 / 取消 / 區域太大，可直接翻譯此頁 / 已翻譯該區域。键名 ↑ ↓ Enter Esc 写在代码里，不翻译。现有的「取消」都在设置页的对话框按钮下（`options.*.cancel`），也没有「确认」，所以没有跨界面复用，新增在 `palette.pick` 下。
- **体积**（gzip）：content 7.60 → 7.63 KB（`paletteActions`）；page-runtime 26.45 → 26.67 KB（`region`、`sourceLength`、所有权与加载点修正）；palette-runtime 14.26 → 17.69 KB（预算 18）。palette-runtime 增加 3.43 KB，与方案估算的 +3.5 KB 相当（包含引入的 `dom-rules` 跳过与块级判断、完整拦截列表、栈与稳定窗、按压守卫与播报序号）。PR5 只剩约 0.31 KB 余量。
- **测试**：单测 +73（2021 → 2094，文件 87 → 88）：
  - `pick.test.ts`（新增）47：候选块 10（视口中心取块、中心无候选时依次试 40%/60%/30%/70%、跳过宿主与 `et-tr` 归属、body / html / nav / aria-hidden / 可编辑 / 输入框 / 空处无候选且 Enter 无效）；扩缩 3；稳定窗 3；上限 2；按键与按压 17（按键不到网页且不带修饰键的被 `preventDefault`、带 ⌘ / Ctrl 的不 `preventDefault`；按住的 Enter / Esc 无效而 ↑↓ 连续；伪造事件不处理；点击链接被拦下；悬停类事件含 enter/leave/out 都拦下；右键取消；点框内确认框住的块；不悬停直接点别的块确认被点的块；点在无候选处只吞；双击第二击只吞；稳定窗内点击确认点到的块；点击确认后 500 ms 内双击余下部分不到网页（`pointer*`、`mouse*` 用 Chrome 实际的 `detail: 0`）、之后恢复；守卫期间开始新一轮选择时点击立即可用；守卫期间点自家宿主不被吞；右键取消后漏出的 `mouseup`/`auxclick` 被吞）；焦点与结束 12（焦点在 `ET-PICK` 内、Esc 后还给原输入框并拦 keyup；Enter 翻译、还焦点、播报且 5 秒后清空、宿主复用；没有加入翻译时不播报；新一轮选择或被取消后迟到的结果不播报（2 条）；`cancel` 与 `dispose`；焦点元素不在选择期间时隐藏；`pagehide` 结束；跟随模态对话框重挂、宿主不可见时结束；按键与按压时也检查挂载点与可见性（不等 rAF），不可见时这次按键或按压交还网页；结束后按键与点击回到网页）；高亮框 2。断言读页面 DOM（框的位置与提示条），`Picker` 只暴露 `start`、`cancel`、`dispose`。
  - `session.test.ts` +13：空闲时只译区域内的段（局部会话、不观察视口、不点亮状态点）；已有局部会话时追加、全部已译时返回 false；按住还原过的段从缓存回来也算加入；区域里失败的段 `retry`；在视口内的段立即有加载点、视口外的滚入后出现、滚出消失、滚回再现；整页会话中不动；5 段各 4500 字、合计超过 2 万字时不动；没有可译单元时不留痕迹（含 config 监听已注销）；body 与文档外元素不动；每次区域与按住都重新读布局；之后「翻译此页」沿用区域译文；并发 2 条（区域 rescan 期间「翻译此页」把会话长成整页、区域建会话期间被停止又被按住新建会话，两种都不会被区域 `stop()` 掉）。
  - `palette.test.ts` +5：指令行有自己的图标，指令关闭指令台但焦点交给选择器、Esc 后还给页面输入框；Enter 经 `page.region` 翻译；选择期间再 toggle 先取消再打开指令台；`close()` 与 `dispose()` 打断选择。已有用例中空闲时的指令列表与快捷键列补上新指令（9 处）。
  - `bootstrap.test.ts` +2（`page.region` 不是消息、`region` 加载 page-runtime 并转给 session；halted 时返回 false），两处借出动作表的键名断言补上 `region`；`registry.test.ts` +1（`region.translate` 的 `when` 与匹配）并补上空闲、局部、快速翻译之后三种情境的列表与执行断言；`styles.test.ts` +2（框与超限态、提示条与按键小方块的定稿值）；`dom-rules.test.ts` +2（`sourceLength` 口径、上限常量）并更新 `HOST_TAGS` 断言；`selection/watch.test.ts` +1（`isOwnNode` 认 `et-pick`）；`render.test.ts` 的宿主名锁定断言补上 `ET-PICK`；`isle.test.ts` 的假会话补上 `region`。
  - 先红后绿：首轮实现前 `session.test.ts` 8 条、`bootstrap.test.ts` 4 条、`registry.test.ts` 5 条、`palette.test.ts` 集成用例 4 条失败，`pick.test.ts` 在模块存在前整体失败；`dom-rules`、`watch`、`styles` 的用例是实现后补的。审查修复前新增与改写的用例中 `pick.test.ts` 15 条、`session.test.ts` 12 条失败（其中多数先因返回值改为布尔失败）；另用变异逐条确认会话用例确实能抓住问题：上限改成无穷大、`scanLoading` 改回只看 `visibleRoots`、epoch 改回 `begin` 返回后才记录、去掉 rescan 后的局部检查、去掉 `readStyle` 刷新、去掉 `retry`，各有 1 条用例失败。e2e「按键不滚动页面」在去掉 `preventDefault` 的构建上失败（`scrollY` 变成 1120）。
  - e2e：`palette.e2e.test.ts` +5（74 → 79 通过，2 跳过不变）：从指令台用键盘进入（`/区域` 后 Enter），指针移到 `#intro` 后框贴住它，↑ 扩到 `#article`，Enter 后只有 `#article` 内的段有译文、请求里没有区域外的文字、状态为局部；选择期间真实点击链接不跳转，点击确认的是链接所在段落；鼠标先停在 `#word` 上再用键盘进入（框从视口中心开始，不在 `#word`），在同一点只派发按下与松开、不带移动，确认的是 `#word`（在「总是确认当前框」的旧实现构建上确认会失败）；焦点在页面输入框时进入选择，按 Space、PageDown、↓、↑、← 后页面 `scrollY` 不变（页面可滚动），Esc 后焦点与光标位置回到输入框、网页冒泡阶段没收到任何按键；超过 2 万字的区域框变珊瑚色、提示条换文案，Enter 后仍在选择、没有请求。
- **与方案的偏差**：
  - `ET-PICK` 宿主第一次进入区域选择时创建，之后留在页面上复用（结束后只剩空的读屏播报区），不是只在选择期间存在。这样「已翻译该区域」不会因宿主移除而丢播报；`docs/dom-contract.md` 按实际行为写明。
  - 右键取消只认 `contextmenu`；同一次右键漏出的 `pointerup`/`mouseup`/`auxclick` 由结束后的 500 ms 按压守卫吞掉。Chrome 里每次右键都会派发 `contextmenu`，macOS 上 Ctrl+点击也一样会取消。
  - 左键点击确认的是点到的块（点在框内则是框住的块），不总是「当前候选」；`detail >= 2` 的点击不确认。
  - `region` 返回布尔值（方案原写 `Promise<PageState>`），「已翻译该区域」只在确实加入了翻译时播报，5 秒后清空。
  - Esc 带修饰键时也取消；↑ ↓ Enter 带 ⌘ / Ctrl / Alt 时不作为选择操作，只拦截不 `preventDefault`。
  - 纯键盘进入时，视口中心没有候选会再试 40%、60%、30%、70% 高度。
  - `session.region` 对失败的单元调用 `retry`，对进入翻译且在视口内的单元立即显示加载点。
  - bootstrap 与 session 都判断 halted（bootstrap 返回 false，session 自身也守住）。
  - 「取消」「确认」没有复用设置页对话框按钮的文案（理由见「文案」）。
  - 结束后的按压守卫在 500 ms 内吞掉全部按压类事件，不只 `detail >= 2` 的：Chrome 的 `pointerdown`/`pointerup` 的 `detail` 为 0，按 `detail` 判断挡不住双击第二击的 `pointerdown`。代价是确认后半秒内的一次新单击也会被吞。
- **已知限制**：
  - 网页比我们更早在 window 捕获阶段注册的监听，仍会先收到按键和点击（与方案「残余风险」一致）。
  - 候选块被网页移除后，高亮要等下一次滚动、resize 或换块时才清掉；这期间 Enter 与点击会先检查块是否还在文档里，不会翻译已移除的块。
  - 确认后区域里新出现的内容不会自动翻译，与按住翻译的局部状态一致。
  - 局部会话（按住与区域）里超过 5000 字的单段会被静默跳过，不加「此段过长，未翻译」的提示（整页扫描才加）。
  - 指向 `pre`、按钮、输入框、导航、可编辑区等受保护或跳过的元素时没有候选，需要把指针移到旁边的正文上再 ↑ 扩大；在这些地方点击只吞不确认。
  - 选择期间窗口失去焦点（切到别的应用）不会结束选择，回来后继续；离开页面（`pagehide`）会结束。
  - 纯键盘时候选只能从视口中线的几个点开始，用 ↑ ↓ 调整，不能横向移动。
- **审查修复（check skill 第 1 轮，两位 Opus 审查者，无高危）**：
  1. 点击确认点到的块：框内确认框住的块，框外切到被点的块再确认，无候选只吞；改正原先在无候选处点击仍确认框住块的用例，补「不悬停直接点另一段」的 e2e。
  2. `detail >= 2` 的点击只吞不确认（双击指令行时第二击不会立刻确认视口中心的块）。
  3. 点击确认或右键取消后 500 ms 的按压守卫，吞掉同一手势的后续事件；dispose 时一并注销。
  4. 按住的 Enter / Esc 不再生效，↑↓ 的重复保留。
  5. 播报改为看 `region` 的布尔返回值，带序号丢弃过期结果，5 秒后清空播报区。
  6. rAF 重算时跟随模态对话框重挂宿主，宿主不可见时结束选择。
  7. `pagehide` 时结束选择。
  8. 焦点元素不在选择期间时隐藏。
  9. 纯键盘时视口中心无候选，沿中线依次试 40%、60%、30%、70% 高度。
  10. 悬停类事件对称拦截：加上 enter / out / leave 六种。
  11. 删掉初始化时多建的 `createStyleReader`；用例改为断言页面 DOM，`Picker` 去掉 `picking()`、`current()`。
  12. e2e「光标不动」的断言换成选择期间按 Space、PageDown、↓ 后 `scrollY` 不变（在去掉 `preventDefault` 的构建上确认会失败）。
  13. `region` 返回 `Promise<boolean>`，契约、bootstrap、选择器与「会话接口」一节同步。
  14. 会话所有权：`begin` 调用后立即记下 epoch；结尾的 `stop()` 只停本次新建且仍是局部的会话；`toggleAt` 同样修正；补两条并发用例。
  15. 局部会话的加载点只按真实视口判断，视口外的段滚入后也有加载点。
  16. 「超上限不动」用例改为 5 段各 4500 字（单段不超过 5000 字），并确认把上限改成无穷大时它会失败。
  17. 补测失败段 `retry`、视口内立即显示加载点、「不留痕迹」时 config 监听已注销。
  18. 删掉 `region` 条件里不会成立的 `held`。
  19. `region` 与 `toggleAt` 开头刷新 `readStyle`。
  20. 文档：`et-pick` 的「遮罩」改为「区域选择框」；已知限制补局部会话静默跳过超长单段；实施记录里与代码不符的描述改准确。
- **审查修复第 2 轮（增量审查，无中高危）**：
  1. 守卫不误吞：`start()` 在 `listen(true)` 之前撤掉上一轮的按压守卫；守卫放行落在自家宿主上的事件（`isOwnNode(event.target)`）。补「500 ms 内开始新一轮选择，点击仍能确认」「守卫期间点指令台宿主不被吞」两条单测，实现前都失败。
  2. 对话框被脚本关掉后选择器隐身：挂载与可见性检查抽成 `mounted()`，rAF 重算、`onKey`、`onPress` 开头都调用；注释改准（关闭的对话框已不算 `:modal`，由重挂处理；`checkVisibility` 管 `<html>` 或对话框本身被设成 `display:none`）。补两条单测（按键时随对话框重挂、不可见时按键与按压都交还网页并结束），实现前都失败。
  3. e2e「不移动直接点另一段」改为：先把鼠标停在 `#word` 上再用键盘进入，在同一点只派发按下与松开；在旧实现（总是确认当前框）的构建上确认会失败（等不到 `#word` 的译文）。没有改 harness，直接用 `Input.dispatchMouseEvent`。
  4. 双击守卫用例里 `pointer*` 与 `mouse*` 的余下事件改用 `detail: 0`（与 Chrome 一致）；把守卫改成只吞 `detail >= 2` 的变异会让它失败。

## PR5 实施记录（#79，分支 `feat/m3c-region-exclude`）
- **范围**：拆分表第 5 行与「区域选择器」一节的 `exclude` 部分（重要项 I3）：指令 `region.exclude`、选择器的种类参数、`region('exclude')`、`excludedRoots` 的判断、取消区域里待发与在途的段（不取消 Port 请求，见「与方案的偏差」）、路由变化与 `stop` 时清空、按住时解除整个区域。没有新宿主，DOM 约定不变。
- **代码**：
  - `runtime-contract.ts`：新增 `RegionKind = 'translate' | 'exclude'`；`PaletteActions.region(kind: RegionKind, root)`，返回仍是 `Promise<boolean>`（本次是否改变了什么）。
  - `bootstrap.ts`：`region` 对 `exclude` 在 `page.loaded` 不存在时直接返回 false，不为排除加载 page-runtime；其余与 PR4 相同（halted 返回 false）。
  - `session.ts`：
    - `excludedRoots: WeakSet<Element> | undefined`（没有排除时为 undefined，判断直接短路）与 `excludedRoute`（最近一次排除时的 `routeKeyOf(win.location)`）。`inExcludedRegion(el)` 从 `el` 向上走到 body，任一祖先在 `excludedRoots` 里即为排除。
    - 判断并进 `isExcluded`（「按住不翻译此段」的记录，或在已排除的区域内），所以与它在同样的位置生效：`want`、渲染批次过滤、请求回来的单段错误与单段译文（审查修复 L3：译文只写进内存、不进 `queued`）。`register` 对已在视口范围里的根经 `want` 判断；对过长单元另判断 `inExcludedRegion`：在已排除区域里新登记的过长单元不插「过长未翻译」提示、记入 `unnoted`、不计入 `skipped`，区域恢复时由 `readmit` 补上提示（审查修复 L4）。
    - `region('exclude', root)`（`exclude`，同步执行）：halted、非整页会话（`phase === 'idle'` 或 `scope !== 'page'`）、`root` 是 body 或不在 body 内、`root` 本身或其祖先已被排除时返回 false。开头先 `leaveRoute()`：当前路由键与 `excludedRoute` 不同（换了路由、页面还没变动）时先清空旧路由的区域并 `readmit()`（审查修复 L1）。否则记入 `excludedRoots` 与路由键；对 `root.contains(unit.root)` 的已登记单元，像 `toggleAt` 那样从 `pending/sent/waiting/queued` 移除，另外从 `failed` 移除，`release` 后 `renderer.drop`（移除译文、失败提示与加载点）；然后 `report()`，返回 true。过长提示（`unit.skipped`）不是译文，留在原处。已发出的批次不取消：回来的译文只写进内存（`translations`），不进渲染队列；单段错误被 `isExcluded` 挡在 `markFailed` 之前；这些单元已不在 `sent`，请求结束时也不会因「未答复」重新排队或计入失败。
    - 计数与进度：被排除的单元不在 `pending/waiting/failed` 里，也没有译文，`status()`/`state()` 不把它们算作进行中或失败；只有已发出的请求在返回前仍计入 `inFlight`（不会一直显示进行中）。
    - 清空：`clearState` 清空 `excludedRoots` 与 `unnoted`（`stop()` 与新会话都经过它）；`watch` 的 `onDirty` 开头调用 `leaveRoute()`：当前路由键与 `excludedRoute` 不同就清空，并 `readmit()`，换页后仍保留的容器不必滚出再滚回才恢复。不加 popstate 监听。
    - `readmit(area?)`：对（`area` 内的）已登记单元，跳过根已不在页面里的（交给 rescan 去 `forget`，审查修复 S3）和仍被排除的（嵌套子区域、按住排除的段）；`unnoted` 里的补上过长提示，其余在 `visibleRoots` 里的 `want`。
    - 按住解除：`toggleAt` 在会话就绪后从命中元素向上走到 body，把路过的所有已排除祖先从 `excludedRoots` 删掉（嵌套时都删）。原有的按住处理拆成内部函数 `hold`，在 `try/finally` 里先处理被按住的那段（翻译它），`finally` 里再对最外层被解除的区域 `readmit(freed)`，只在 epoch 未变且未 halted 时进行（审查修复 L2，`hold` 之前记下 epoch）：区域内、在 `visibleRoots` 里的已登记单元 `want`。顺序不能反：先 `want` 会让被按住的段看起来「正在翻译」，按住反而把它还原并排除。区域内另有未被命中的已排除子区域时，它仍然排除。
  - `palette/pick.ts`：`start(saved, kind = 'translate')`；选项 `translate(root)` 改为 `region(kind, root)`。2 万字上限只在 `translate` 时生效（`over` 先判断种类）；聚焦元素的 `aria-label` 改为每次进入时按种类设置；确认后返回 true 时按种类播报「已翻译该区域」或「该区域不再翻译」。视觉、提示条、按键、拦截、守卫都不变。
  - `palette/palette.ts`：`pickRegion(kind)` 把种类交给选择器；选择器选项改为 `region: (kind, root) => deps.page.region(kind, root)`；`region.exclude` 复用 `PATH.region` 图标。没有新样式。
  - `palette/registry.ts`：新增 `region.exclude`（标题「选择不翻译的区域」，英文别名 `exclude`、`skip`、`region`、`area`），`when` 为 `isActive(state)`（整页会话进行中、未 halted、不是局部会话，与「双语对照 / 只看译文」同一判断；halted 时 `listCommands` 本来也返回空），表中位置在 `region.translate` 之后。两条区域指令的可用条件互斥，同一查询（如 `/区域`、`area`）只会列出其中一条。`CommandApi.pickRegion(kind?)`。
- **文案**（三种语言同步）：`palette.regionExclude`「选择不翻译的区域」/ Select an area not to translate / 選擇不翻譯的區域；`palette.pick.excluded`「该区域不再翻译」/ Area no longer translated / 該區域不再翻譯。
- **体积**（gzip，含审查修复）：content 7.63 → 7.65 KB（预算 7.75）；page-runtime 26.67 → 26.95 KB（预算 28）；palette-runtime 17.69 → 17.76 KB（预算 18，余约 0.24 KB）。
- **测试**：单测 +16（2094 → 2110，文件 88 不变）：
  - `session.test.ts` +11：排除后滚入视口的已登记段不翻译、区域里新出现的内容也不翻译、区域外照常；已插入的译文与失败提示被移除，`failed`/`translated` 与状态点随之更新，「重试失败的段落」不再发区域里的段；已发出的请求回来后不写译文、不记失败、状态为 done；已到达但未渲染的译文不写进区域；等待发送的段不再发出；`stop()` 后清空；路由变化（伴随 DOM 变化）后清空，区域里的段从内存恢复、不重发；按住区域内一段解除整个区域，按住的段与区域内其他可见段一起发出，再排除再按住时从内存恢复；嵌套区域（已覆盖的返回 false；按住外层区域里的段只解除外层，内层仍排除；按住内层的段解除内层）；命中点外有两层已排除区域时都解除；返回值（空闲、局部会话、body、文档外元素、halted 都返回 false）。
  - `pick.test.ts` +2：`exclude` 不受 2 万字上限限制（框不变珊瑚色、提示条为正常态、Enter 以 `exclude` 确认）；按种类设置聚焦元素的 `aria-label` 并按种类播报，下一次不带种类的选择回到 `translate`。既有用例的选项 `translate` 改名为 `region`，断言补上种类参数。
  - `registry.test.ts` +1（`region.exclude` 的 `when`、标题、`/区域`、`area`、`exclude` 匹配），整页会话四种情境的列表补上新指令，「翻译」子串匹配补上新指令，执行断言 `pickRegion('exclude')`；`palette.test.ts` +1（整页会话中 `/区域` 只列出「选择不翻译的区域」，图标与区域指令相同，↑ 后 Enter 以 `exclude` 调用 `page.region`，焦点回到页面输入框），两处整页会话的列表与快捷键列补上新指令；`bootstrap.test.ts` +1（未加载 page-runtime 时 `exclude` 返回 false 且不加载；加载后透传；halted 后返回 false）。
  - 审查修复另加 `session.test.ts` +6（2110 → 2116），见下方「审查修复」。
  - 先红后绿：实现前 33 条失败（新增 16 条全部失败；另 17 条是改写的既有用例：`pick.test.ts` 选项改名 11 条、`registry.test.ts` 列表与执行 6 条），整页会话的两处列表断言在实现后补上。另用变异确认会话用例能抓住问题：去掉路由清空、去掉按住后的 `readmit`、`isExcluded` 去掉区域判断、去掉排除时的取消，各有 1–5 条用例失败。
  - e2e：`palette.e2e.test.ts` +1（79 → 80 通过，2 跳过不变）：把一段屏内短段、`#spacer` 与 `#far` 包进 `#tail`，其后加区域外的 `#after`；整页翻译后用指令台进入「选择不翻译的区域」，指针停在短段上、↑ 扩到 `#tail`、Enter；读屏播报「该区域不再翻译」，区域里已插入的译文移除；滚到 `#far` 后 `#after` 出现译文，`#tail` 内没有任何 `et-tr`，请求里没有 `#far` 的文字，`#intro` 的译文仍在。在不记录 `excludedRoots` 的构建上该用例失败（`#tail` 内出现 2 条译文）。
- **与方案的偏差**：
  - 判断没有另写三处，而是并进 `isExcluded`，与「按住不翻译此段」共用 `want`、渲染过滤与单段错误三处；`register` 经 `want` 判断。
  - 路由变化清空后，对视口范围内的已登记单元重新 `want`（`readmit()`），按住解除也用同一个函数；方案只写了清空。
  - 过长提示不随排除移除。
  - `root` 是 body 时也返回 false（选择器本来不会给出 body）。
  - 拆分表第 5 行写的「取消在途请求」没有照做：已发出的 Port 请求不取消（同一批里多半还有区域外的段），只把区域里的单元移出 `sent`，回来的译文只写进内存、不渲染，单段错误不计入失败，请求结束时也不重新排队。区域里还没发出的段（`pending`、等待重试的 `waiting`）确实不再发出。
  - 区域里新出现的过长段落不插提示、不计数，区域恢复时补上；排除前已有的过长提示保留。
- **已知限制**：
  - 排除只在本页这次翻译内有效，不持久化（见 `docs/plans/m3d.md` 决定 5：站点规则只内置、不开放编辑）；刷新、「显示原文」结束翻译、单页应用换页后都要重新排除。
  - 路由变化要等下一轮 DOM 变动（`onDirty`）才清空；只改 URL、页面内容不变时不清空。
  - 已发出的批次不取消，返回前灵岛仍显示进行中；译文进内存，之后解除排除时直接从内存显示。
  - 排除后区域里的段落仍留在登记表和视口观察里（开销与整页翻译相同），只是不再请求、不再渲染。
  - 排除按元素身份记录（`WeakSet`）。同一路由下网站把整个容器换成新元素（框架重渲染、「加载更多」重建列表）时，排除对新容器无效，区域会重新翻译，需要再排除一次。
- **审查修复（check skill 第 1 轮，Opus 审查者，无中高危）**：
  1. L1 换了路由、页面还没变动时再排除，旧路由的区域会一直留着：`exclude()` 开头调用 `leaveRoute()`（与 `onDirty` 共用），路由键不同就先清空旧区域并 `readmit()`，再记这次的区域与路由键。
  2. L2 按住期间 halt，`finally` 里的 `readmit(freed)` 仍会 `want` 并从内存往页面插入译文：`hold` 之前记下 epoch，只在 epoch 未变且未 halted 时 `readmit`。
  3. L3 区域被排除后回来的译文仍进 `queued`，16 ms 内按住这段会被当成「即将显示」而按掉：单段译文回来时 `isExcluded` 的只写内存、`answered`，不进渲染队列。按住排除的单段（`excluded` 映射）走同一判断：以前同样的窗口里再按住会把它又按掉，现在会从内存恢复，符合「再按住恢复翻译」；其余按住用例不变。
  4. L4 已排除区域里新出现的超长内容仍插提示、计数增加：`register` 里在已排除区域内的过长单元不插提示、记入 `unnoted`、`state()` 不计入；`readmit` 在区域恢复（按住解除、换路由）时补上提示与计数（rescan 不会补：`settle` 保留已登记的单元）。排除前已有的提示仍保留。
  5. S1 e2e 保真：进入选择前先等 `#tail-head` 出现译文，排除后断言它被移除。
  6. S2 已知限制补上「排除按元素身份记录，容器被整个换掉后失效」。
  7. S3 `readmit` 跳过根已不在页面里的单元。
  8. S4「与方案的偏差」补上「不取消 Port 请求」。
  - 测试：`session.test.ts` +6（2110 → 2116）：换路由后页面变动前排除新区域，旧路由的区域先恢复、新区域保留（L1）；按住期间 halt 不再往页面写译文（L2）；区域里回来的译文在渲染窗口内按住能恢复（L3）；按住排除的单段在其译文刚回来时再按住能从内存恢复、不重发（L3 同一判断）；区域里新出现的过长内容无提示、无计数，按住解除后补上提示且计数为 1（L4）；换路由时区域里已离开页面的段不发请求（S3）。实现前 5 条失败；S3 的用例在修复前也通过：按住解除时 `area.contains` 已排除离开页面的根，换路由的 `readmit()` 之后，同一轮 `onDirty` 的 rescan 会在 50 ms 防抖的 flush 之前 `forget` 它，所以这条只是防御，没有能先失败的公开路径。e2e 改动 S1 是加强断言，不是先失败的用例。

## 附录 A：第 1 稿审查处理记录（Opus 对抗式审查，2026-11-23）
| 编号 | 问题 | 处理 |
|---|---|---|
| B1 | 在指令台里打的字会冒泡到网页，触发网页的快捷键 | 采纳：Shadow 内对按键与输入事件 `stopPropagation`；捕获阶段的残余风险写进最脆弱的假设，并加入手测网站（决定 4） |
| B2 | 区域翻译没有上限，局部译文也没有撤销入口 | 采纳：沿用 2 万字上限；`page.restore` 对局部会话也可用 |
| I1 | 抽通用加载器省不出空间 | 采纳实测结果：申请 content 7.75 KB；deps 改为通用 `send` |
| I2 | Esc 层级的前提有误，要改 `card.ts` 和 `isle.ts` | 改为三者互斥（决定 5），不改 `card.ts`；`isle.ts` 的 Esc 让步计入 PR1 |
| I3 | `exclude` 只在 discover 里判断，挡不住已登记的单元 | 判断放进 `want`/`register`/渲染过滤三处，并取消在途段；路由变化和 `stop` 时清空；按住时解除整个区域的排除 |
| I4 | 区域选择期间焦点还给了网页，拦截列表也不全 | 焦点留在 `ET-PICK` 内，用完整拦截列表，右键退出；常驻层零改动 |
| I5 | 输入前缀会高亮指令，容易误触 | 非 `/` 输入时 Enter 永远执行翻译 |
| I6 | 快速翻译只能译成目标语言 | 方向反转（决定 7），使用协议已有的 `target` 和 `force` |
| I7 | 灵岛铰链漏了两套状态机的联动 | 写进 PR6 的范围与体积 |
| I8 | `showModal` 下提示条同样会被遮住 | 改为挂进对话框子树，或模态期间不打开，写进最脆弱的假设 |
| I9 | 扩展重载后旧页面上指令台的行为没定义 | 加载走 `isContextLost`；`halted` 时显示刷新提示；失联后隐藏 ⌘ |
| S1 | 引用行号有误 | 已逐处更正 |
| S2 | 有未声明的偏离 | 补上同宿主偏离、路线图变更、DOM 约定 |
| S3 | PR1 过大，PR3 应拆开 | 拆成 6 个 PR |
| S4 | `isle.dock` 可删；窄消息要校验 sender | 删掉 `isle.dock`；两条窄消息校验 sender |
| S5 | `Alt+K` 与 accesskey 冲突，还缺 build 断言 | 改用 `Alt+Shift+K`；补 build 断言；按快捷键可开可关 |
| S6 | 部分指令的可用条件有误 | `retry` 与 `hasRetry` 一致；`halted` 时禁用；`engine.switch` 标题按状态区分；底部停靠的位置另行规定 |
| S7 | 在指令台里按住 Ctrl 会切换段落 | `isTypingFocus` 把自己的宿主算作正在输入 |
| S8 | 体积估算偏乐观 | page-runtime 一开始就申请 28 KB；palette-runtime 预算改为 15 KB |
| S9 | iframe 里关闭后焦点回不去 | 改为对 iframe 元素调用 `focus()` 交还焦点 |
