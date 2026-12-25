# M4-E1 输入翻译

> 状态：方案第 2 稿，2026-11-30 用户批准（含「设计」原型、第 9 节新文案与「需要你确认的事」4 条，均按建议）；已实现（#100），见文末「实施记录」。
> - 第 1 稿经 Opus 对抗式审查，结论「改完再交用户」：9 条必须修改都已改，建议修改的处理见文末「审查记录」。
>
> 依据：
> - `docs/plans/m4.md`「E1 输入翻译」与「需要你决定的事」第 2、3、5 条（用户 2026-11-26 全部按建议）：新按需模块 `input-runtime`，常驻层只加一条消息路由；入口为快捷键 + 右键菜单「翻译此输入框」；译成「输入翻译目标语言」（默认 English）并替换原文，气泡可「还原」、`Ctrl+Z` 也能撤销；不写缓存；兼容清单与 IME 不误触；预算 content 8.0 KB、input-runtime 10 KB。
> - `docs/reviews/2026-11-13-ui-ux-design.md`「3.6 输入翻译」（第 290–312 行）。本稿与它的出入见「与既有约定的偏差」。
> - HANDOFF 第 3 节：默认快捷键不用 Option 组合；按需模块单文件、零 import、不含扩展地址；对外 DOM 约定改动须进 `docs/dom-contract.md`（本稿不新增 DOM 约定）。
> - 调研：FluentRead `src/features/input-translation/`（附录 A）、本仓库接入点（附录 B）、Chrome 官方快捷键帮助页与 `chrome.commands` 文档（附录 C）。

## 差异化
- **撤销不丢**：FluentRead 给原生 `input`/`textarea` 写值用原生 setter，浏览器的撤销记录会被清掉，`Ctrl+Z` 回不到原文。我们所有输入框都先走 `execCommand('insertText')`，撤销记录保留；只有它完全没生效才退回别的写法，气泡里始终有「还原」。
- **默认可用、零配置**：FluentRead 的输入翻译默认关闭，要先在设置里选触发方式。我们装好就能用：macOS 有默认快捷键，所有平台右键都有「翻译此输入框」，翻译服务直接沿用整页翻译的设置。
- **不常驻监听按键**：快捷键走 `chrome.commands`，右键走 `contextMenus`，常驻内容脚本不用在每个页面监听 keydown，没有三连空格那种误触和状态机。
- **写不回也不白翻、绝不写坏**：编辑器拒绝写入时，气泡显示「复制译文」；写入只生效一半时立即停手并如实告诉用户，不再叠加第二种写法。
- **不留草稿**：输入框里的文字不读、不写翻译缓存，也不和其他请求合并（FluentRead 跟随全局缓存开关）。

## 设计
- **原型**：Design 画布「译屿 · Islet Translate 界面原型」的「M4 输入翻译」页（https://claude.ai/artifact/GJTgsP7SFHmhP6M2SczwTp#page-m4e1），画板 `InputTranslateE1`（https://claude.ai/artifact/GJTgsP7SFHmhP6M2SczwTp#artboard-InputTranslateE1）：A 六种气泡状态（含暗色网页上的「完成」）、B 气泡规格标注、C 设置页「通用」新增一行、D 右键菜单示意；右侧便签说明交互。
- **复用的现有部件**：划词卡片与灵岛的材质 token（`--et-color-isle-*`、`--et-shadow-isle`、`--et-color-accent`；亮色网页上就是深色石墨岛，`:host([data-et-theme="dark"])` 切暗色），配色照 `SelectionM3a` 画板；closed Shadow DOM + `adoptedStyleSheets` 挂样式（同 `selection/card.ts`）；设置页「通用」的下拉行（同目标语言那一行）。
- **气泡**：一条胶囊，高 32px，圆角 16px，挂在输入框下沿左对齐、间距 6px；下方放不下就放上方；横向夹在可视视口内。内容是「状态图标 + 一句话 + 至多一个文字按钮」；按钮是真 `<button>`，可见底 28px，点击区用透明 padding 扩到 44px。

| 状态 | 文案 | 按钮 | 存活 |
|---|---|---|---|
| 翻译中 | 正在翻译… | 取消 | 直到结果返回 |
| 完成 | 已翻译（副文案「⌘Z 也能撤销」） | 还原 | 6 秒；鼠标停在气泡上时不计时 |
| 已是目标语言 | 已经是 English，不用翻译 | — | 3 秒 |
| 失败 | `errorText(error)` 或「翻译失败」 | 重试 | 6 秒 |
| 写不回 | 这个输入框不接受写入 / 框里有链接或图片，没有写入 / 译文看起来不完整，没有写入 | 复制译文 | 直到关闭或焦点离开输入框与气泡 |
| 写了一半 | 输入框只改了一部分，可用 ⌘Z 撤销 | 复制译文 | 同上 |
| 不能用 | 见第 2 节拒绝条件的提示 | — | 3 秒 |

- 「⌘Z 也能撤销」只在走了 `execCommand` 那条路时显示；Windows/Linux 显示 `Ctrl+Z`。
- 翻译中给输入框加 `aria-busy="true"`，**所有退出路径**（完成、失败、作废、dispose）都恢复原值。
- 读屏：气泡里放一个常驻的 `role="status"` 节点（同划词卡片做法），状态切换时改它的文字，不临时新建 live 节点。
- 不画规范 3.6 的右上角 20px「翻译中」胶囊：小输入框里会压住文字，和下方 Toast 也是两处 UI，统一成一个气泡。

## 方案

### 1. 入口
- **快捷键**：新命令 `translate-input`，`suggested_key: { default: 'Alt+Shift+Y', mac: 'MacCtrl+Shift+I' }`。依据：Chrome 官方帮助页写明 Windows/Linux 的 `Alt+Shift+I` 是「Open a feedback form」，`chrome.commands` 文档说部分 Chrome 快捷键始终优先、扩展无法覆盖；`Ctrl+Shift+I` 是开发者工具。**原定「Windows/Linux 不设默认键」（总方案第 2 条的预定分支）不可行**：Chrome 要求 `suggested_key` 至少有当前平台的键或 `default`，否则拒绝加载整个扩展（只写 `mac` 在 macOS 上可用、在 Windows/Linux 上整个扩展加载失败；`default: ""`、`mac: ""` 同样被拒；2026-11-30 本机三种写法实验复现，CI 的 Linux e2e 全部失败即由此发现）。用户 2026-11-30 决定：Windows/Linux 默认用 `Alt+Shift+Y`（Chrome 帮助页列出的 Windows/Linux Alt+Shift 组合只有 I 反馈表单、A 聚焦非活动对话框、T 聚焦工具栏、N 分屏，Y 未被占用；S、K 是本扩展已用的），macOS 保持 `⌃⇧I`。这是第 4 个、也是最后一个默认快捷键名额（上限是 4 个 suggested key，命令数本身不限）。用户可在 `chrome://extensions/shortcuts` 修改。
- **右键菜单**：新菜单项 `translate-input`，`contexts: ['editable']`，标题「翻译此输入框」，`documentUrlPatterns` 沿用 `MENU_URL_PATTERNS`。
- **分发**：后台 `context-menu.ts` 的命令与菜单点击都发 `input.translate` 给顶层框架（`frameId: 0`）。菜单点击时带上 `info.frameId`：不为 0 说明右键点在 iframe 里，runtime 只提示「暂不支持网页内嵌框架里的输入框」。
- **常驻层**：`bootstrap.ts` 加 `lazy('input')` 与 `onMessage('input.translate', …)`，`content.ts` 加一个 loader。和 palette、selection 完全同一个模式，不加任何常驻监听。

### 2. 找目标、取文本
- 目标 = `deepActiveElement(document)`（`selection/watch.ts:52` 已有，穿透 open shadow root）。右键时 Chrome 会先把焦点给被点的输入框，所以两种入口都用焦点元素（见「最脆弱的假设」第二条）。
- 拒绝条件（依次判断，命中就显示对应提示，不发请求）：
  1. 焦点是 `IFRAME`/`FRAME` 元素 → 「暂不支持网页内嵌框架里的输入框」，气泡挂在那个 iframe 下沿。
  2. 不是可编辑元素，或 `disabled`、`readOnly`、`aria-disabled="true"`、`aria-readonly="true"` → 「请先点进一个输入框」，气泡在视口顶部居中。可编辑元素 = `textarea`、`type` 属于 `text/search/url/email/tel` 的 `input`、或 `isContentEditable` 为真的元素（取 `contenteditable` 的最外层宿主：从焦点向上找，直到父元素不再 `isContentEditable`）。
  3. `type=password`（右键菜单在密码框上也会出现），或 `closest('.cm-editor, .CodeMirror, .monaco-editor, .ace_editor')` → 「不翻译密码框和代码编辑器」。
  4. 文本去空白后为空 → 「输入框是空的」。
  5. 超过 **2000 字符**（与划词、指令台的 `MAX_SOURCE_LENGTH` 一致）→ 「文字太长，最多翻译 2000 字」。理由：流式单条请求没有批量那套长度对照与撤回，长文本被模型截断或超出 Google 单条长度时，截断的译文会覆盖整框、后半段草稿消失。
- 取文本：`input`/`textarea` 取 `value`；`contenteditable` 取 `innerText`（保留段落换行）。**整框翻译**，不看选区。
- **归一化**（取文本、读回比较、快照共用同一个函数 `normalize`）：去掉 `U+200B`、`U+FEFF`，NBSP 换成空格，`\r\n` 统一成 `\n`；有 `[data-slate-placeholder]` 时按空处理。比较两段文本是否相同时再去掉全部空白。

### 3. 请求
- runtime 自己建 Port 客户端（同 `palette-runtime.ts:20` 的 `createPortClient`），发一条 `TranslateRequest`：`items: [{ id, text }]`、`source: 'auto'`、`target: config.language.inputTarget`、`stream: true`（单条走 text 模板，换行原样保留；流式片段不显示，只用最终结果）、新字段 `noCache: true`。
- 翻译服务、风格、术语**全部沿用整页翻译的设置**，不新增输入翻译专属的服务或风格选项（见「需要你确认的事」第 1 条）。
- 结果是 `disposition: 'same-language'`，或译文与原文归一化后相同 → 「已经是 English，不用翻译」，不写回。
- **长度对照**：写回前用 `weightedLength`（`codec.ts:297`，与批量的长度对照同一口径）比较；译文不到原文的三分之一（原文加权长度 ≥ 15 时才判断，同 `RATIO_FLOOR`）→ 「译文看起来不完整，没有写入」+ 复制译文。
- **后台 `noCache`**：
  - `TranslateRequest` 加 `noCache?: true`，`parseTranslateRequest`（`service.ts:140-186`）按 `force` 的写法校验并保留（第 1 稿漏了这里：解析会重建请求，未知字段会被丢掉）。
  - `service.ts` 在 `noCache` 时：不读缓存（:383、:521），交给调度器的 `persist` 传 `undefined`（:508、:563；调度器 `scheduler.ts:105`、:748 已允许不传），不 `touch`（:581）。
  - 调度器按缓存键合并相同段落（`scheduler.ts:95`）：`noCache` 请求的键追加本次请求独有的后缀，不与划词、指令台同时翻的同一段合并，也就不会借它们的 `persist` 落盘。
  - Google 回退到 `/single` 时是 GET（`google.ts:69`），草稿会出现在 URL 里：`noCache` 请求的 fetch 加 `cache: 'no-store'`，不进 HTTP 缓存。
  - 单测锁住：`noCache` 请求前后缓存条目数不变、不与并发请求合并；不带 `noCache` 的请求行为与缓存键逐字不变。
- 不另设客户端超时：沿用调度器的时限（LLM 180 秒，`scheduler.ts:45`），翻译中气泡始终有「取消」。

### 4. 写回
先选中全部内容，再按顺序试。**每一步之后**等一帧再加最多 300ms（`MutationObserver` 或 `input` 事件提前结束等待），把读回的文本（归一化后）分三种情况处理：

- 等于预期译文 → 成功；
- **与写前快照相同**（这一步完全没生效）→ 试下一步；
- **变了但不等于预期**（写了一半、被 `maxlength` 截断、编辑器异步删了内容等）→ **立即停手**，不再试下一步，显示「输入框只改了一部分，可用 ⌘Z 撤销」+ 复制译文。

| 目标 | 第 1 步 | 第 2 步 |
|---|---|---|
| `input`/`textarea` | `focus` + `select()` + `execCommand('insertText', false, 译文)`：进浏览器撤销记录，触发真实的 `input` 事件，React/Vue 受控组件能收到 | 原生 `value` setter（取原型链上的）+ 派发 `input`、`change`（bubbles）；撤销记录会丢，「完成」不显示 `⌘Z` 提示 |
| `contenteditable` | 选区设为宿主全部内容，等 `selectionchange`（最多 120ms）让编辑器同步自己的选区，再 `execCommand('insertText')`：Chrome 会派发 `beforeinput`/`input`，Lexical、Slate、ProseMirror、Quill 2 都按自己的模型处理；进撤销记录 | 合成可取消的 `beforeinput`（`inputType: 'insertReplacementText'`，带 `dataTransfer` 与 `targetRanges`），给只认 `beforeinput` 的编辑器 |

- 写入单行 `input` 前，译文里的换行换成空格（预期文本同样处理）。
- **不用合成 `paste`**：Quill 1.x 的粘贴处理不调用 `preventDefault`，而是把焦点移到隐藏容器、稍后删掉选区并插入容器内容；合成 paste 没有默认动作，容器是空的，整框会被删光。第 1 稿的「被 `preventDefault` 即视为接管」判断对它无效，所以整个去掉，改用上面的「三种情况」判定。
- **含格式的富文本不写**：宿主里有 `img`、`a[href]`、`[contenteditable="false"]`（@提及、卡片一类）、`blockquote`（如 Gmail 的引用原文）、`table`、`video`、`iframe` 时，整框替换会丢掉它们。这时照常翻译，但不写回，显示「框里有链接或图片，没有写入」+ 复制译文。加粗、斜体这类行内格式会丢，可接受，写进已知限制。
- **写不回**：所有步骤都「完全没生效」→ 「这个输入框不接受写入」+ 复制译文。原文确实没动，所以这里可以说「没有写入」。
- **复制译文**：`navigator.clipboard.writeText`（由用户点击触发）；被页面的 Permissions-Policy 拒绝时，退回在气泡的 shadow root 里放一个临时 `textarea` 再 `execCommand('copy')`。成功后提示「已复制」。
- 自己写回期间设一个标记（目标元素 + 一次性 token），第 5 节的监听据此跳过自己触发的事件，不把自己的写入当成用户改动。
- 写回前检查目标 `isConnected`（单页应用换页后元素可能已被移除），不在文档里就静默作废。

### 5. 作废
- **时机**：取文本、记编辑代与快照、挂监听，必须放在 runtime 加载与读配置等所有 `await` 之后的**同一个同步块**里完成，中间不留空档。
- **目标**：常驻层收到消息时先记下焦点元素，再加载 runtime；同步块最前面核对焦点仍是它，不是就静默取消。
- 每个元素一份**编辑代**（`WeakMap<Element, number>`），加**快照**：归一化后的文本（不用 `innerHTML`：编辑器重渲染、Grammarly 一类扩展改 DOM 都会让它变，导致请求被无故作废、「还原」变灰）。
- 只在有请求在途或气泡显示时，在 `document` 捕获阶段挂 `beforeinput`（只用来认出「还原」等待期间的用户输入，见第 6 节）、`input`、`compositionstart`、`compositionupdate`、`compositionend`、`focusout`、`keydown` 监听，气泡消失就全部卸掉（runtime 不常驻监听）。开放 shadow DOM 里的事件用 `composedPath()` 判断是否发生在目标内。
- **点气泡不算离开**（第 1 稿的硬伤：点按钮时 mousedown 会把焦点交给按钮，输入框随即 focusout，会话被作废、气泡被移除，click 永远不触发）：
  - 气泡 shadow root 里对 `pointerdown`、`mousedown` 调 `preventDefault`，焦点和编辑器选区都留在输入框，`click` 照常触发；
  - `focusout` 的 `relatedTarget` 是气泡宿主（键盘 Tab 到气泡上）时不算离开；
  - `document.hasFocus()` 为 false（切到别的应用、窗口失焦）时不算离开，回来后继续。
- 作废条件（任何一条成立就取消请求、静默收起气泡、恢复 `aria-busy`，不写回）：
  - 用户改了内容：非自己写入的 `input` 事件（包括 `isComposing` 为真的）让编辑代 +1，或结果返回时快照对不上；
  - 输入法组合开始或进行中（`compositionstart`、`compositionupdate`）；
  - 焦点真正离开目标与气泡（按上面三条排除后）；
  - 翻译中按 `Esc`（只在有请求在途时 `preventDefault`，否则放行给页面）；
  - 再按一次快捷键或右键菜单：在途时等于「取消」，不在途时对当前焦点重新开始；
  - 配置变化：`InputRuntimeDeps` 带 `watchConfig`（与其他 runtime 一样由常驻层注入；现有代码没有名为 `config.changed` 的消息，第 1 稿写错了）；
  - 页面隐藏（`visibilitychange` 为 hidden）、目标被移出文档。
- 规范 3.6 说「用户继续输入则取消本次翻译，静默丢弃结果」：照做，不弹「已取消」。

### 6. 还原
- 写回成功后保存原文（只在 runtime 内存里，气泡消失即丢弃）和写后快照。
- 「还原」按钮只认 `isTrusted` 点击；先校验写后快照仍一致（用户没再改过）：
  - 一致且这次走的是 `execCommand`：先 `execCommand('undo')`，读回等于原文即成功（格式也能一起回来）；不等于原文时，等待期间用户动过手（可信的 `beforeinput`）就不写、按「不一致」提示，否则按下一条处理；
  - 一致但走的是 setter 或合成 `beforeinput`：用第 4 节同一条写回链路写回原文；
  - 不一致：按钮变灰，提示「内容已改动，请用 ⌘Z 撤销」。
- **写入前都要确认仍能编辑**（`isWritable`，翻译、润色、还原共用）：变成只读或禁用就不写，显示「这个输入框不接受写入」；「还原」也不执行 `undo`，因为撤销记录整个页面共用，可能撤掉别的框里的字。例外是撤掉我们自己写了一半的内容。
- 「重试」（失败状态）重新读取当前文本再发请求，不复用旧文本。

### 7. 失败文案
翻译失败时气泡文字用划词卡片同一个 `errorText(error)`（`src/content/error-text.ts`，优先用后台带来的 `userMessage`，限流、没配置密钥等都有现成说明，不新增错误文案）；拿不到 `AppError` 时显示「翻译失败」。

### 8. 配置与设置页
- `schema.ts` 的 `language` 加 `inputTarget: z.enum(LANGUAGE_CODES)`，`defaults.ts` 默认 `'en'`；`types.ts`、`merge.ts`、`paths.ts`（`ConfigPath`）同步。新增字段带默认值，**不升 `schemaVersion`**（HANDOFF 第 3 节规则）。
- 设置页「通用」在「目标语言」下面加一行「输入翻译目标语言」，下拉选项同目标语言；说明文字见第 9 节。
- 弹出面板、指令台不加入口（指令台体积只剩约 0.2 KB）。

### 9. 新增文案（需你确认；简体、繁体、英文三语同步）
| key（示意） | 简体 | 繁体 | English |
|---|---|---|---|
| `manifest.commands.translateInput`（命令描述与右键菜单共用） | 翻译此输入框 | 翻譯此輸入框 | Translate this text box |
| `options.general.inputTarget` | 输入翻译目标语言 | 輸入翻譯目標語言 | Text box translation language |
| `options.general.inputTargetHint` | 在网页输入框里按快捷键或右键选择「翻译此输入框」，把写好的文字译成这种语言。 | 在網頁輸入框裡按快捷鍵或按右鍵選擇「翻譯此輸入框」，把寫好的文字譯成這種語言。 | Press the shortcut or right-click a text box and choose "Translate this text box" to translate what you've written into this language. |
| `input.translating` / `input.cancel` | 正在翻译… / 取消 | 正在翻譯… / 取消 | Translating… / Cancel |
| `input.done` / `input.restore` | 已翻译 / 还原 | 已翻譯 / 還原 | Translated / Restore |
| `input.undoHint`（`$1` = ⌘Z 或 Ctrl+Z） | $1 也能撤销 | $1 也能復原 | $1 also undoes |
| `input.same`（`$1` = 语言名） | 已经是 $1，不用翻译 | 已經是 $1，不用翻譯 | Already in $1 |
| `input.failed` / `input.retry` | 翻译失败 / 重试 | 翻譯失敗 / 重試 | Translation failed / Retry |
| `input.rejected` | 这个输入框不接受写入 | 這個輸入框不接受寫入 | This text box won't accept the text |
| `input.rich` | 框里有链接或图片，没有写入 | 框裡有連結或圖片，沒有寫入 | Has links or images, so nothing was replaced |
| `input.truncated` | 译文看起来不完整，没有写入 | 譯文看起來不完整，沒有寫入 | The translation looks incomplete, so nothing was replaced |
| `input.partial`（`$1` = ⌘Z 或 Ctrl+Z） | 输入框只改了一部分，可用 $1 撤销 | 輸入框只改了一部分，可用 $1 復原 | Only part of the text was replaced. Press $1 to undo |
| `input.changed`（`$1` 同上） | 内容已改动，请用 $1 撤销 | 內容已改動，請用 $1 復原 | The text has changed. Press $1 to undo |
| `input.copy` / `input.copied` | 复制译文 / 已复制 | 複製譯文 / 已複製 | Copy translation / Copied |
| `input.noTarget` | 请先点进一个输入框 | 請先點進一個輸入框 | Click into a text box first |
| `input.frame` | 暂不支持网页内嵌框架里的输入框 | 暫不支援網頁內嵌框架裡的輸入框 | Text boxes inside embedded frames aren't supported yet |
| `input.excluded` | 不翻译密码框和代码编辑器 | 不翻譯密碼框和程式碼編輯器 | Password fields and code editors are skipped |
| `input.empty` | 输入框是空的 | 輸入框是空的 | The text box is empty |
| `input.tooLong`（`$1` = 2000，按界面语言格式化） | 文字太长，最多翻译 $1 字 | 文字太長，最多翻譯 $1 字 | Too long. Up to $1 characters |

语言名取 `languageName()` 的本地名称（English、日本語……，与设置页下拉一致，不另做翻译）。

### 10. 体积
- content：+约 150 B（一个 loader、一条路由），预算按已批的 7.75 → **8.0 KB** 改 `check-size.mjs`。
- input-runtime：估 7–8.5 KB（写回链路约 2 KB、作废与监听约 1 KB、气泡与样式约 2 KB、`tokens-isle.css` 约 0.7 KB、Port 客户端约 1.5 KB、`LANGUAGES` 表与 `weightedLength`、`errorText` 约 0.5 KB），预算按已批的 **10 KB** 新增一条。
- background：+约 0.2–0.3 KB（命令、菜单项、`noCache` 解析与三处跳过、键后缀、`no-store`）。现余约 0.68 KB，E2 约 0.3、F 约 0.1，合计约 0.6–0.7 KB，很紧；实测超出就先停下报批，不擅自调预算。
- options：+约 0.3 KB，余量充足。

### 11. 改动清单（超过 8 个文件，已知悉）
| 文件 | 要点 |
|---|---|
| `src/entrypoints/input-runtime.ts`（新） | 注册 factory 到 `Symbol.for(INPUT_RUNTIME_KEY)`，注册时不碰 DOM、config、i18n、Port |
| `src/content/input/target.ts`（新） | 第 2 节：找目标、拒绝条件、取文本、`normalize`（纯函数为主） |
| `src/content/input/write.ts`（新） | 第 4 节写回链路与三种情况判定；`execCommand`、选区、事件派发做成注入的环境函数，便于单测 |
| `src/content/input/session.ts`（新） | 第 3、5、6 节：请求、编辑代与快照、监听挂卸、还原 |
| `src/content/input/bubble.ts`、`styles.ts`（新） | 「设计」节的气泡 |
| `src/content/runtime-contract.ts` | `INPUT_RUNTIME_KEY`、`InputRuntimeDeps`（含 `watchConfig`）、`InputRuntime`、`InputRuntimeFactory` |
| `src/content/bootstrap.ts`、`src/entrypoints/content.ts` | `lazy('input')`、`input.translate` 路由、loader |
| `src/lib/messaging/*`（ProtocolMap、`TranslateRequest`） | `'input.translate'` 消息（带可选 `frameId`）；`noCache?: true` |
| `src/lib/translate/service.ts`、`scheduler.ts`（如需）、`engines/google.ts` | `noCache` 解析、跳过读写与 touch、键后缀、`no-store` |
| `src/lib/context-menu.ts`、`src/entrypoints/background.ts` | 命令与 `editable` 菜单项、`frameId` 透传 |
| `wxt.config.ts` | `translate-input` 命令、WAR 条目 |
| `src/lib/config/{schema,defaults,types,merge,paths}.ts` | `language.inputTarget` |
| `src/entrypoints/options/GeneralPage.tsx` | 新增一行 |
| `src/locales/{en,zh_CN,zh_TW}.yml` | 第 9 节文案 |
| `scripts/check-size.mjs`、`scripts/check-build.mjs` | 预算；WAR 列表、`RUNTIME_KEYS`、`translate-input` 的 `suggested_key` 恰为 `{ default: 'Alt+Shift+Y', mac: 'MacCtrl+Shift+I' }`、且每条带 `suggested_key` 的命令都必须有非空 `default` 的断言 |
| `tests/e2e/input.e2e.test.ts`（新）、`tests/e2e/fixtures/*` | 见「测试」 |
| `CHANGELOG.md`、`HANDOFF.md`、`README*.md`、`docs/known-issues.md` | 文档同步（本批不改 `docs/dom-contract.md`） |

## 与既有约定的偏差
| 原文 | 本稿 | 理由 |
|---|---|---|
| 规范 3.6：默认 `⌥I`，可选三连空格 | macOS `⌃⇧I`，Windows/Linux `Alt+Shift+Y` + 右键菜单，不做三连空格 | 总方案第 1 条已定；Windows/Linux 原定「无默认键」因 Chrome 规则不可行，改键见第 1 节（用户 2026-11-30 决定） |
| 规范 3.6：在带 `[data-et-ignore]` 的元素中禁用 | 不做 | 这个属性目前不存在，加上就是新的对外 DOM 约定；代码编辑器、密码框已按选择器排除 |
| 规范 3.6：右上角「翻译中」胶囊 + 下方 2.5 秒 Toast | 只有下方一个气泡，完成后 6 秒 | 一处 UI；「还原」按钮需要时间点到 |
| 规范 3.6：失败 3 秒消失 | 失败 6 秒，带「重试」 | 给出可操作的下一步 |
| 规范 3.6：回填用 `execCommand`，不支持时用 `InputEvent` 兜底 | 同，另加「变了但不等于预期就停手」的判定，原生控件再多一步 setter | 防止写两份或写一半 |

## 需要你确认的事
1. **风格与术语跟随整页翻译**：设了「文学意译」，输入框也按文学意译译出。替代方案是输入翻译固定用「通用」风格，但要多一条规则、用户也看不到。建议跟随，E2 润色再给输入框专门的写法。
2. **整框翻译、最多 2000 字**：不支持只翻选中的一部分（选区会让还原、快照、预期文本都复杂一倍）；2000 字上限与划词、指令台一致，防止长文本被截断后覆盖草稿。
3. **含链接、图片的富文本不写回**：只给「复制译文」。替代方案是照写、丢掉链接和图片，但 Gmail 回复里的引用原文和签名会被压成纯文字，风险太大。
4. 第 9 节文案。

## 不做
- iframe 里的输入框（只提示）；`about:blank`、`srcdoc` 一类 iframe 里的编辑器（如 TinyMCE、CKEditor 4）右键菜单项根本不出现，也给不了提示（写进已知限制）。
- closed shadow root 里的输入框（拿不到焦点元素，等于「请先点进一个输入框」）。
- 三连空格等页面内按键触发；输入翻译专属的翻译服务、风格设置；`data-et-ignore`。
- 双语追加（原文下面加译文）；翻译中逐字显示流式结果。
- 指令台、弹出面板里的入口。

## 测试
**单测（vitest，node 环境 + happy-dom；仓库没有 jsdom）**
- happy-dom 对 `execCommand`、`targetRanges`、`clipboardData` 的支持不可靠：`write.ts` 把这些做成注入的环境函数，单测用假实现覆盖分支，真实行为只在 e2e 与真机验证。
- `target.ts`：每种拒绝条件；`contenteditable` 最外层宿主；`normalize`；Slate 占位按空；2000 字上限。
- `write.ts`：第 1 步成功；第 1 步完全没生效 → 第 2 步；第 1 步写了一半 → 停手、不调第 2 步、报「写了一半」；单行 `input` 换行换空格；含 `a[href]` 等 → 不写；读回比较忽略空白差异。
- `session.ts`：结果返回前用户输入 / `compositionstart` / `compositionupdate` / `focusout` 到页面别处 / `Esc` / 再次触发 → 不写回、取消请求、`aria-busy` 恢复；`focusout` 到气泡宿主、`document.hasFocus()` 为 false → 不作废；自己写回触发的 `input` 不算用户改动；还原时快照不一致 → 不写；气泡消失后监听全部卸掉；长度对照不足三分之一 → 不写。
- `service.ts`：`parseTranslateRequest` 保留 `noCache`；`noCache` 时 `getMany`、`put`、`touch` 均未调用；与同文本的并发普通请求不合并；不带 `noCache` 的请求行为与缓存键逐字不变。
- 配置：旧配置合并后 `inputTarget` 为 `'en'`。

**e2e（`tests/e2e/input.e2e.test.ts`；`h.tell('input.translate')`（`harness.ts:733`）代替命令与菜单，输入和点击用 CDP 真实事件，焦点模拟已开启；Google 模拟服务）**
1. `textarea` 中文 → 英文写回，`Ctrl+Z` 回到原文（CI 是 ubuntu 无头可直接发；本地 macOS 的 CDP 按键要带 `commands: ['undo']`）。
2. React 受控 `input`（fixture 页内联一个最小受控组件）写回后，组件 state 也是译文。
3. `contenteditable` 写回；**用真实鼠标点击**「还原」恢复原文（锁住「点气泡不算离开」）。
4. 结果返回前继续输入：不写回；密码框、空输入框、焦点在 `body`：出现对应提示。
5. 同语言：英文原文 → 「已经是 English」，原文不动。
6. 缓存不落盘：翻译完成**之后**再开设置页发 `cache.stats` 取 `count`（`protocol.ts:129`），与翻译前相同（先开设置页会让测试页失焦，所以顺序不能反）。
7. 写不回：fixture 里一个拦掉所有 `beforeinput` 与 `input` 的 `contenteditable` → 「这个输入框不接受写入」，点「复制译文」后剪贴板是译文（用 `Browser.grantPermissions` 授予剪贴板权限）。

`npm run check`（含 `check:size`、`check:build`、`check:i18n`）与 `npm run build && npm run test:e2e` 全部通过。

## 真机验收（生产构建，`npm run build` 后加载 `.output/chrome-mv3`）
1. macOS `⌃⇧I`、Windows 或 Linux `Alt+Shift+Y` 生效，且不与页面或 Chrome 冲突。
2. 兼容清单，每个站点做「翻译 → `⌘Z` / 还原 → 再翻译 → 发送或保存」：
   - 原生：任意搜索框、GitHub issue 评论框（`textarea`）；
   - `contenteditable`：普通 `contenteditable` 示例页；
   - Lexical（lexical.dev playground）、ProseMirror（prosemirror.net 示例）、Slate（slatejs.org 示例）、Draft.js（draftjs.org 示例）、Quill 2（quilljs.com 示例），再找一个仍在用 Quill 1.x 的页面；
   - 预期：每个站点要么写回成功，要么显示「复制译文」或「只改了一部分」，**不允许出现两份译文或原文被清空而没有提示**。
3. 中文输入法组合中按快捷键：不翻译、不打断组合。
4. 翻译中继续打字：译文不写回。
5. 点气泡上的「还原」「复制译文」「重试」：都能点到，点完输入框仍有焦点。
6. iframe 里的编辑器（如 CodePen 预览区里的 textarea）右键：出现 iframe 提示。
7. 在输入框里选中一段文字再右键：「翻译选中文字」与「翻译此输入框」同时出现，Chrome 会把它们折进扩展名的子菜单，确认体验可接受。
8. 读屏（VoiceOver）能听到「已翻译」。

## 最脆弱的假设
本方案假设**主流富文本编辑器会接受 `execCommand('insertText')`**（Chrome 会为它派发 `beforeinput`/`input`，编辑器按自己的模型处理），或至少接受合成的 `beforeinput`。如果某个编辑器两者都不认，这个编辑器上就只能「复制译文」。设计已为此变形：每一步都读回判定，「变了但不对」立即停手，失败时给复制，最坏情况是「多点一下复制」，不会损坏草稿而不告诉用户。真机验收第 2 条就是检验它；若 Lexical、ProseMirror 两个都只能复制，就在 README 和 known-issues 里如实写明支持范围，再决定是否为它们做专门的写入路径（不在本批）。

第二个假设：**右键时焦点已经落在被点的输入框上**（Chrome 的 mousedown 会聚焦可编辑元素）。若某些自定义编辑器阻止了 mousedown 默认行为，右键入口会提示「请先点进一个输入框」，用户先左键点一下即可；不为此在常驻层记录右键目标（会增加常驻体积和监听）。

## 已知限制（写进 known-issues）
- iframe、closed shadow root 里的输入框不支持；`about:blank`/`srcdoc` iframe 里连右键菜单项都不出现。
- 原生 setter 那条退路会丢浏览器撤销记录，只能靠「还原」。
- 富文本只写纯文字：加粗、斜体等行内格式会丢；含链接、图片、@提及、引用的不写回。
- 代码编辑器靠选择器排除，未列出的编辑器可能被翻译。
- 快捷键按下前已经开始的输入法组合检测不到，只能在之后的 `compositionupdate` 时作废。
- 推理模型慢时最长要等调度器的 180 秒时限，可随时「取消」。

## 附录 A：FluentRead 调研（`src/features/input-translation/`）
- 入口是页面内 keydown（Ctrl+Enter、三连空格等），默认关闭；没有 `chrome.commands`、没有右键菜单。
- 原生控件：原生 value setter + `input`/`change`，同步写、不读回，撤销记录丢失。
- 富文本：选区就绪后等 `selectionchange`（120ms + 16ms），依次 `beforeinput` → 合成 `cut`（删空时）→ 合成 `paste` → `execCommand`；读回 `textContent` 去换行比较；被接管后 300ms 内未确认就返回 unsupported，不补写；全程不写 `innerHTML`。
- 作废：每元素 editGeneration（WeakMap）+ 值快照（原生取 value，富文本取 innerHTML），`internalWriteElement` + token 区分自己写入；compositionstart 作废；富文本 focusout 作废；配置变化作废。
- 还原：闭包存原文，校验快照后用同一写回链路写回；气泡 8 秒，closed Shadow DOM，按帧重定位。
- 目标语言独立（默认 en），服务可单独选；缓存跟随全局开关。
- 借鉴：编辑代 + 快照双保险与「自己写入」标记；「接管后不补写」的思路；写回失败给可复制的译文。不照搬：原生控件丢撤销；合成 paste（Quill 1.x 会删光）；`innerHTML` 快照；三连按键状态机；可单独配服务与提示词。

## 附录 B：本仓库接入点
- 按需模块模式：`content.ts:49-58` 的 `loader()`、`bootstrap.ts:104` 的 `lazy()`、`runtime-contract.ts` 的 KEY 与类型、`wxt.config.ts:32-48` 的 WAR。
- 命令：`wxt.config.ts:51-70`，分发在 `context-menu.ts:107-128`；菜单在 `context-menu.ts:34-49`，`contexts` 类型目前只有 `'selection' | 'page'`。
- 翻译：Port `TRANSLATE_PORT_NAME`，`TranslateRequest` 有 `source`、`target`、`stream`、`force`，无缓存开关，`parseTranslateRequest`（`service.ts:140-186`）会丢掉未知字段；`service.ts:351` 按 `stream` 选 text / batch 模板；同语言跳过在 `service.ts:300-312`，返回 `disposition: 'same-language'`；调度器按缓存键合并（`scheduler.ts:95`），`persist` 可不传（:105、:748）。
- 复用：`deepActiveElement`（`selection/watch.ts:52`）；IME 判断见 `palette/keys.ts:9-17`；浮层样式与挂载见 `selection/card.ts:513-538`、`selection/styles.ts`；`errorText`（`content/error-text.ts`）；`weightedLength`（`translate/codec.ts:297`）；`MAX_SOURCE_LENGTH`（`selection/request.ts:20`）。
- 按住翻译与划词圆点在输入框获得焦点时都不触发（`hold/watch.ts:23-32`、`selection/watch.ts:69`），按 `⌃⇧I` 不会误触它们。

## 附录 C：快捷键核实（2026-11-30）
- Chrome 帮助「Chrome keyboard shortcuts」（https://support.google.com/chrome/answer/157179）：Windows/Linux 的 `Alt+Shift+I` 为「Open a feedback form」；`Ctrl+Shift+I` 为开发者工具；macOS 只列 `⌘⇧I`，未列 `⌃⇧I`。
- `chrome.commands` 文档（https://developer.chrome.com/docs/extensions/reference/api/commands）：部分系统与 Chrome 快捷键始终优先、扩展不能覆盖；建议快捷键最多 4 个。
- **更正（2026-11-30）**：原先「`suggested_key` 可只写 `mac` 等单个平台」的判断有误。只写单个平台会让其他平台的扩展加载失败：Chrome 要求至少有当前平台的键或 `default`。本机实验：只写 `windows`、加空 `default`、加空 `mac` 三种写法均失败（整个扩展被拒绝加载）。所以必须带非空 `default`，`check-build` 已加断言。

## 审查记录（第 1 稿，Opus 对抗式审查，2026-11-30）
| 发现 | 处理 |
|---|---|
| 点气泡按钮会让输入框失焦、会话作废，按钮点不动；窗口失焦也会作废 | 采纳：第 5 节「点气泡不算离开」三条；e2e 第 3 条用真实点击 |
| `parseTranslateRequest` 会丢掉 `noCache`；调度器按键合并会借别的请求落盘 | 采纳：第 3 节解析、`persist: undefined`、键后缀 |
| 5 万字上限：流式单条无长度对照，截断译文会覆盖草稿 | 采纳：上限 2000，写回前长度对照 |
| 写回可能清空或写两份：Quill 1.x 合成 paste 删光；`maxlength` 写一半后又 setter 再写 | 采纳：去掉合成 paste；contenteditable 先 `execCommand`；「变了但不对」立即停手并如实提示 |
| 读回比较与快照归一化不足，`innerHTML` 快照易误判；`input` 里的换行 | 采纳：统一 `normalize`、快照用文本、单行换空格 |
| 富文本整框替换丢链接、图片、引用与签名 | 采纳：含这些节点时不写，给复制；`execCommand` 路径的还原用 `undo` |
| IME 只监听 `compositionstart` | 采纳：加 `compositionupdate`/`end`，`isComposing` 的 input 算改动；按下前已开始的组合写进已知限制 |
| `data-et-ignore` 是新的对外 DOM 约定 | 采纳：去掉，列入偏差表 |
| 取值、快照、挂监听的时机 | 采纳：所有 `await` 之后的同一个同步块 |
| 建议：`watchConfig`、文案 `$1`、常驻 live 节点、`isConnected`、`aria-busy` 全路径恢复、`composedPath` | 全部采纳 |
| 建议：`about:blank`/`srcdoc` iframe 无菜单；有选区时两项折进子菜单 | 写进已知限制与真机验收第 7 条 |
| 建议：剪贴板被策略禁止、Google `/single` GET、重试重读、超时口径、体积漏项、测试环境与 e2e 细节、行号 | 全部采纳 |

## 实施记录（2026-11-30）

分支 `feat/m4e1-input-translate`，基于 main `60e0981`。

### 范围
按第 1–10 节实现。与第 11 节改动清单的出入：`src/lib/config/merge.ts`、`paths.ts` 无需改动（`mergeDefaults` 按默认值递归补字段，`ConfigPath` 与白名单都从 `types.ts`、`schema.ts` 推导，只改了 `paths.test.ts` 的期望列表）；`scheduler.ts` 无需改动（`persist` 本来可不传，合并靠缓存键，键后缀在 `service.ts` 里加）；`src/entrypoints/background.ts` 无需改动（菜单与命令的分发都在 `context-menu.ts`，`send` 是泛型转发）；第 11 节写的 `engines/google.ts` 实为 `src/lib/translate/providers/google.ts`。另改了 `src/lib/config/client.ts`（内容侧读配置时校验 `inputTarget`）、`src/lib/translate/types.ts`（`ProviderContext.noStore`）、`src/lib/translate/codec.ts`（导出 `RATIO_FLOOR`）与 e2e 的 `harness.ts`（`shadow()` 支持 `tag[attr]`、新增 `grantClipboard()`）。

### 要点
- **按需模块**：`src/entrypoints/input-runtime.ts` 只注册 factory；逻辑在 `src/content/input/`：`target.ts`（第 2 节，`normalize`、`sameText`、`inspect`、`findTarget`，复用 `selection/watch.ts` 的 `deepActiveElement`）、`write.ts`（第 4 节，`writeText` / `writeBack` 与真实 DOM 的 `createWriteEnv`）、`session.ts`（第 3、5、6 节）、`bubble.ts` + `styles.ts`（「设计」节，图标与尺寸取自 `InputTranslateE1` 画板）。
- **写回判定**：每一步之前读一次、之后先等一帧，再等最多 300ms（`MutationObserver` 或 `input` 事件触发后再隔一帧复查），读回等于预期即成功并提前结束；到时仍不等于预期时，与这一步之前的读数相同算「没生效」试下一步，否则算「写了一半」立即停手。
- **作废**：监听只在请求在途或气泡显示时挂在 `document` 捕获阶段；`focusout` 先排除「到气泡宿主」，再在下一个宏任务里看 `document.hasFocus()` 与新的焦点（仍在目标内或在气泡上就不算离开）。
- **后台**：`parseTranslateRequest` 保留 `noCache`；`service.ts` 在 `noCache` 时两处 `getMany` 换成空 Map、两处 `persist` 传 `undefined`，`touched` 因此为空、不 `touch`；缓存键末尾加 `#<请求序号>`；`context.noStore` 让 Google `/single` 的 GET 带 `cache: 'no-store'`。不带 `noCache` 的请求逐字不变（M4-A 的缓存键快照测试仍通过）。
- **气泡宿主**：`<div data-et>` + closed shadow root，首次使用时挂到 `<html>` 末尾（目标在打开的模态 `dialog` 里时挂进该对话框），之后保留复用，读屏的 `role="status"` 节点始终是同一个。

### 测试增量
- 单元：`target.test.ts` 15、`write.test.ts` 14、`session.test.ts` 58、`bootstrap.test.ts` +2、`context-menu.test.ts` +2、`service.test.ts` +7、`google.test.ts` +1、配置 +2（`parse.test.ts`、`client.test.ts`）。数字含下文三轮「实现审查」的补测。
- e2e：`tests/e2e/input.e2e.test.ts` 10 个（方案「测试」7 条，同语言单列一条，审查后加页面撤回浏览器编辑、`maxlength` 截断两条），fixture `tests/fixtures/e2e-input.html`。
- 反向验证：去掉缓存键后缀时「与并发请求不合并」单测失败；去掉 `noCache` 时 e2e「缓存不落盘」失败（`count` 为 1）。

### 体积实测（gzip）
- content：7.67 → 7.75 / 8.0 KB（预算按已批由 7.75 改为 8.0）。
- input-runtime：9.42 / 10 KB（新增；方案估 7–8.5，Port 客户端与 `errors` 比估计大；三轮审查修复共 +0.31）。
- background：65.32 → 65.47 / 66 KB（+0.15，方案估 0.2–0.3），余约 0.53 KB，预算未动。
- options：102.69 → 102.75 KB；popup 83.54 → 83.56 KB；page / selection / palette runtime 不变。

### 与方案的偏差
1. **气泡宿主用 `div[data-et]`，不新增标签名**：方案要求不新增 DOM 约定；`docs/dom-contract.md` 已把「带 `data-et` 属性的元素」列为插件界面，页面扫描器也跳过它（`dom-rules.ts` 的 `OWN_ATTR`），所以不用新建 `et-input` 一类标签。
2. **拒绝条件 2 与 3 的顺序**：密码框不在第 2 条的「可编辑 `input` 类型」里，照字面会先报「请先点进一个输入框」，第 3 条永远走不到；实现让 `type=password` 通过第 2 条（仍检查 `disabled`、`readOnly` 等），由第 3 条报「不翻译密码框和代码编辑器」。
3. **还原失败时的提示**：方案只写了还原成功与快照不一致两种情况。原生输入框写回原文「写了一半」时先退回译文（见下文审查第 L2 条），退回成功显示 `input.rejected`，退不回或是富文本时显示 `input.partial`，都不带按钮（「复制译文」复制的是译文，不适用）；还原成功后气泡直接收起。不新增文案。
4. **拒绝提示（「不能用」）不挂作废监听**：它只是 3 秒的提示，没有会话可作废；新的触发会直接替换它。
5. **e2e fixture 路径**：方案写 `tests/e2e/fixtures/*`，仓库的 fixture 实际放在 `tests/fixtures/`（harness 只从那里取），新 fixture 为 `tests/fixtures/e2e-input.html`。
6. **e2e 剪贴板**：按方案用 `Browser.grantPermissions` 授权后在页面里 `navigator.clipboard.readText()` 读回；为此在 harness 加了 `grantClipboard()`。
7. **原生输入框「写了一半」一律退回原文**（审查 L2 与 T2(b) 的合并）：审查要求 setter 写了一半时用 setter 写回原文，同时要求 `maxlength` 截断（走 `execCommand` 那一步）的 e2e 最终为原文、显示「这个输入框不接受写入」。第 2 轮审查后定为：原生 `input`/`textarea` 无论哪一步写了一半，都**只用原生 setter** 写回原文，不调用 `undo`（撤的是撤销栈顶，可能是用户的历史，且会抢焦点）。写回前确认框里仍是这一步刚写完时的读数（`partial.after`），用户在等待窗口里改过就不碰；焦点已在页面别处时照样退回（第 3 轮审查后，焦点只决定气泡时长：已在别处时用 `FAILED_MS` 自动消失，否则常驻）。读回等于原文就显示 `input.rejected` + 复制译文；否则显示 `input.partial`，此时撤销栈顶通常就是我们 `exec` 那一步，`⌘Z` 提示属实。例外：等待窗口里用户打过字时，栈顶是用户的输入；setter 那一步写了一半、又被 setter 改成第三种内容后，`⌘Z` 能否撤回未验证（文案同样带 `$1`，不新增文案）。`contenteditable` 不退回（撤销历史归编辑器管），照常显示 `input.partial`。「还原」按钮在 `exec` 路径上仍先 `undo`（用户主动点的，且已校验写后快照一致）。
8. **Chrome 不为 `execCommand` 派发 `beforeinput`**：e2e 实测（fixture 计数为 0），方案「最脆弱的假设」里「Chrome 会为它派发 `beforeinput`/`input`」的前半句不成立，编辑器只能从 `input` 事件或 DOM 变化里得知这次写入。所以审查 T2(a) 的「拦掉 beforeinput」无法让第 1 步失效，fixture 改为同时拦 `beforeinput` 并撤回带 `inputType` 的浏览器编辑，用来验证退到 setter。
9. **快捷键改为 Windows/Linux `Alt+Shift+Y`**：原方案「Windows/Linux 不设默认键」会让这两个平台整个扩展加载失败（Chrome 要求 `suggested_key` 有当前平台的键或 `default`，原因与实验见第 1 节与附录 C），由 CI 的 Linux e2e 全部失败发现；用户 2026-11-30 决定改用 `Alt+Shift+Y`，macOS 仍为 `⌃⇧I`。

### CI 修复（2026-11-30）
快捷键改为 `{ default: 'Alt+Shift+Y', mac: 'MacCtrl+Shift+I' }`，并在 `scripts/check-build.mjs` 加断言：每条带 `suggested_key` 的命令都必须有非空 `default`，`translate-input` 的值恰为新值。README、CHANGELOG、HANDOFF 同步。

### 实现审查（check，第 1 轮，2026-11-30）
| 发现 | 处理 |
|---|---|
| M1：写回阶段（`result()` 已清掉 `request`、在 `await write()`）点「取消」、Esc、再按快捷键都不按「在途」处理，写回循环照跑 | `writeText` 接收 `alive()`，每一步开始前检查，`contenteditable` 两步在等 `selectionchange` 之后、真正写之前再查一次；还没有一步改动内容就被取消 → `cancelled`，静默收起；已有一步改动 → 不再试下一步，照常判定，并把会话接回来显示结果（`adopt`）。会话加 `writing` 标记，`inFlight()` 统一给 Esc、快捷键与「取消」用。单测：写回等待中取消不调后续步骤、Esc 与快捷键同样算在途、第 1 步已改动后取消仍显示「已翻译」、选区等待中取消不调 `execCommand` |
| L1：结果返回时焦点已在页面别处（没收到 `focusout`）仍会写回并抢焦点 | `result()` 开头用 `focusElsewhere()`（与 `focusout` 判定共用）检查，成立就静默作废。补单测 |
| L2：setter 写了一半也提示 `⌘Z` | 见上文偏差第 7 条（第 2 轮改为只用 setter）；`WriteOutcome.partial` 带 `via`。补单测：setter 半写退回、exec 半写退回、还原半写退回译文、富文本不退回 |
| L3：拒绝提示的计时器会在下一次 `start()` 读配置期间触发 `close()`，把新的开始作废；`place()` 里发现目标已移除会重入 `close()`，之后仍可能起计时器 | `start()` 开头 `stopTimer()`；`show()` 之后气泡已不显示就不再起计时器。补单测 |
| L4：不自动消失的气泡在目标被移除、页面不滚动时一直留着 | 这类气泡显示期间每 1 秒（`GONE_CHECK_MS`）查一次 `isConnected`，`close()` 清掉该计时器。补单测（含「不留计时器」） |
| T1：长度下限用例的数据删掉下限判断也能过 | 改为「你好」→「H」（加权 6 对 1），临时删掉 `RATIO_FLOOR` 判断后确认失败，已恢复 |
| T2：e2e 缺 setter 退路与 `maxlength` | 新增两条，见偏差第 8 条 |
| 后台：术语回退路径未覆盖 `noCache` | `service.test.ts` 补「术语标记丢失走回退时 `getMany`、`put`、`touch` 都不调用」 |
| 文档：HANDOFF 的 M4-D 措辞、快捷键名额、实施记录的改动清单 | 已改；已知限制补 L5（transform 祖先错位）、A1（第 2 步与迟到插入叠加） |

### 实现审查（check，第 2 轮，2026-11-30）
第 1 轮的退回写法引入了新问题，本轮为最后一轮修复。
| 发现 | 处理 |
|---|---|
| F1：`exec` 半写后用 `undo` 退回，撤的是撤销栈顶；用户在等待窗口里打过字时会多撤掉用户自己的一步 | 退回不再调用 `undo`，只用 setter。`partial` 带上这一步写完那一刻的读数 `after`（`writeText` 在 `run` 之后、`settle` 之前读），退回前框里读数与 `after` 不一致（有人改过）就不退回，直接显示 `input.partial`。单测：等待窗口内输入 → 不调 setter |
| F2：`write.ts` 的 `undo` 会 focus 目标，用户已点进别的框时抢焦点；接回的会话（`adopt`）不会再收到 `focusout`，常驻气泡永远不消失 | 显示结果前一律判断 `focusElsewhere(element)`：成立时「写不回 / 写了一半 / 富文本」的气泡改用 `FAILED_MS` 定时消失（本轮还让它跳过退回，第 3 轮 R2 撤回了这一点，见下）。单测见第 3 轮 |
| F3：`undo` 退回失败后再提示 `⌘Z` 不诚实 | 随 F1 一并消除：只用 setter，退不回时栈顶就是我们 `exec` 那一步 |
| F4：`start()` 没停掉 `goneWatch`，读配置期间它可能 `close()` 掉新的开始；退回期间不算「在途」，dispose 后仍可能写 | `start()` 开头同时 `stopGoneWatch()`；退回期间置 `writing`，开始写之前检查会话仍在且未 dispose。单测：读配置期间旧气泡的检查触发也不作废新的开始；写回途中 dispose 后不再退回。退回里的这一检查与 `revert()` 入口之间没有 `await`，属防御性写法，无法单独做反向验证；dispose 场景实际由 `adopt` 拦下 |
| F5：测试缺口 | 选区等待期间 `alive` 由真变假（`selectionchange` 与 20ms 计时器两路翻转，`execCommand` 桩在 `finally` 里清理）；接回后「还原」有效、继续打字收起气泡；结果路径上原生框退回失败显示 `input.partial`；框已不在时以 `FAILED_MS` 显示的气泡不留计时器；`writeText` 最后一步跑完后被取消返回 `cancelled`。每条都临时改坏代码确认失败后恢复 |
| F6：文档 | known-issues 第 9 节补「写回第一步已写入后再取消仍显示结果」；CHANGELOG「写回中都能取消」改准确；去掉「先 undo 再 setter」的说法 |

### 实现审查（check，第 3 轮，2026-11-30）
| 发现 | 处理 |
|---|---|
| R1：「还原」写了一半时焦点已离开，气泡常驻（不会再有 `focusout` 来作废它） | 还原路径同样先算 `focusElsewhere`，成立时气泡用 `FAILED_MS`；是否退回与结果路径一致，走同一个 `revert`。单测「a half restore with the focus gone elsewhere (R1): the bubble goes by itself」，把时长改回 0 后失败 |
| R2：结果路径里焦点已离开就跳过退回，会把半截译文留在框里 | 去掉这一特殊处理：原生框写了一半一律走 `revert`（只用 setter、保留 `after` 校验）；焦点只决定气泡时长，三种气泡在焦点已离开时都用 `FAILED_MS`。F2 用例改写为「the focus already in another box (F2): still put back with the setter, the bubble goes by itself」，恢复跳过退回、或让退回后的气泡改回常驻，都会失败 |
| R3：文档措辞 | known-issues 第 9 节第 11 条补全取消后的三种结果与 6 秒自动消失；CHANGELOG 改为「通常会先退回原文（框已被用户改过或退不回时除外）」；偏差第 7 条补撤销栈顶的例外并改为「焦点已离开也退回」；第 2 轮 F2 改为「显示结果前一律判断」 |

### 真机验收后的修正（2026-12-08，`fix/input-undo-hint`，#105）
- 真机验收（`docs/reviews/2026-12-07-m4-acceptance-codex.md`）：Lexical、ProseMirror、Quill 1.3.7 / 2、`textarea`、普通 `contenteditable` 写回与撤销键都正常；Slate、Draft.js 能写回，但撤销键撤不回（两者自管撤销历史，Chrome 不为 `execCommand` 派发 `beforeinput`），气泡却显示「⌘Z 也能撤销」。
- 修正：`showDone` 在宿主位于 `[data-slate-editor]` 或 `.DraftEditor-root` 内时不显示 `input.undoHint`；「还原」不变（真机确认可用）。`input.partial`、`input.changed` 两句同样带撤销键，未改（需要新文案），记入 `docs/known-issues.md` 第 9 节第 7 条。
- 测试：`session.test.ts` +3（Slate、Draft.js 无提示且「还原」在；Lexical 宿主仍有提示）。
- 体积：input-runtime 9.96 → 9.98 KB（预算 10 KB 内，未调预算）。
