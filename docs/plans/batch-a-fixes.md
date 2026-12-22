# 批次 A：图表公式、密钥保存、密码框、Gemini 截断

> 来源：[全量审查](../reviews/2026-12-20-full-code-review.md) 第 3 节。用 `think` skill 出方案。行号以 `21ead12` 为准。
> 范围：A1、A2、A4、A5。A6 实测走不通，不做；A3 另出方案。

## 目标与不做的事

- 图表文字不再被翻译，带公式的句子整句翻译，译文里看得到公式。
- 密钥离开输入区就保存；翻译或润色**整个输入框**时，标明是密码的框一律拒绝；Gemini 没正常结束的译文不进缓存。
- 不加设置项、界面文案、权限和依赖。
- **不做 A3**（密钥换存储位置）：涉及数据迁移，单独出方案。`src/lib/translate/secrets.ts` 被用户设置的 `Read(**/secrets*)` 规则禁读，需用户先调整规则。
- **不做 A6**（删除服务后收回主机权限）：Chrome 不允许，见「实测」第 5 条。

## 实测（2026-12-22，Chrome for Testing）

1. **A1 复现**：`<text>`、`<title>`、`<annotation>` 都被送翻；公式把一句拆成两段；译文插进了 `<svg>` 和 `<semantics>`。
2. **A1 原型**（临时 worktree，改动即下文做法）：
   - KaTeX、MathJax 2（CHTML、SVG）、MathJax 3 和维基百科的行内公式各变成一个占位标签，整句送翻，译文里的公式克隆看得见；
   - 独立成行的公式和 svg 仍把前后文字分开；`aria-hidden` 或 `role="img"` 的 svg 与旧代码一样不分段；
   - 引擎丢掉占位时，「仅看译文」保留原文，公式和行内 `code` 都还在；
   - 指针停在 KaTeX 或 MathJax 3 公式上按住翻译，整句译出；
   - content 仍为 7.81 KB，page-runtime 27.46 → 27.74 KB（上限 32），palette-runtime 17.94 KB（上限 21）。
   - 公式用的是手写的同构 DOM，没有加载真库。
3. **Google 保留公式占位**：10 个合成句（每句 1–8 个并列占位，不含嵌套）译成中文、日文，20/20 完整。LLM 没测，所以有第 2 条的兜底。
4. **A2 行为**（审查者在真实 Chrome 里临时实现，用的是把 `onBlur` 放在容器上的写法；最终写法见 PR 2，实现后要重测）：Tab 到「显示」不保存，再 Tab 保存一次；回车保存一次；不重复保存。
5. **A6 走不通**（对照实验）：两个扩展只差有无覆盖所有网页的 `content_scripts`。有的调 `permissions.remove` 报 `You cannot remove required permissions`，没有的返回成功。译屿必须在所有网页注入，所以收不回。「已授权后再收回」要点浏览器弹窗，自动化没测到。

官方依据：Gemini 文档写明 `finishReason` 为空表示模型还没停止生成，`STOP` 是自然结束；Chrome 文档写明必需权限不能移除。

## PR 1：图表和公式（A1）

分支 `fix/skip-svg-keep-formulas`。

1. `src/content/dom-rules.ts`
   - `isFormula(el)`：匹配 `math, mjx-container, .katex, .MathJax, .MathJax_CHTML, .MathJax_SVG, .mwe-math-element`。
   - `formulaAround(el)`：元素所在的最外层公式。
   - `isNeverProse(el)`：`tagName` 转大写后在 `SKIP_TAGS` 里，或者是公式。`isProtected`、`isSkipped` 拆成「`isNeverProse`」加「按标记跳过」（`role`、`translate`、`aria-hidden` 等）两部分，规则不变。
   - `isDisplayBreak(el, readStyle)`：元素是 svg 或公式，没有被标记跳过，而且独立成行（计算样式不是行内，或里面有 `math[display="block"]`）。
   - `isInlineElement`：`display` 为 `math` 时算行内（浏览器给行内 `<math>` 的值是 `math`，独立成行的是 `block math`）。
2. `src/content/segment.ts`
   - `isVerbatim` 加上 `isFormula`：公式原样克隆进译文，和行内 `code` 一样。
   - `sanitizedClone` 的链接检查按 `localName === 'a'` 认链接，`href` 与 `xlink:href` 都用 `new URL(值, baseURI)` 判断协议。SVG 的 `<use>`、`<image>` 不动。
3. `src/content/discover.ts`：跳过的元素满足 `isDisplayBreak` 时，标记为分段边界。
4. `src/content/render.ts`
   - 占位没还原、且丢掉的是公式或带文字的原样元素（如 `code`）时，「仅看译文」不隐藏这一段的原文。
   - 弹性布局里找译文插入点时，公式算作内容，译文放在公式后面。
5. `src/content/session.ts`（按住翻译）、`src/content/palette/pick.ts`（选区域）：指针在公式上时，从公式的父元素开始找段落。
6. `src/content/page-language.ts`：语言采样改用 `isNeverProse`。
7. `docs/dom-contract.md:23`：「仅看译文」下仍是双语的情形，补上「公式或代码的占位丢失的段落」。

**为什么不能只跳过**：跳过的元素不进译文，读者会看到缺了公式的句子。几种公式库的可见部分都是 `aria-hidden`，只保留 `<math>` 会得到看不见的公式，所以要整体保留容器。FluentRead 的 `isMathRendererElement` 也把公式容器当整体保护。
**与既有约定**：`m2-page-translation.md:92` 定了跳过 `svg`、`math`，本次让它生效；`:344` 把 MathJax 留给 M3 站点规则，本次改为通用规则，因为只修大小写会让这类段落的译文缺公式。

**行为变化**
- Mermaid 等放在 `<svg>` 里的文字今后不翻译，包括 `foreignObject` 里的 HTML。
- 行内 `code` 占位丢失的段落，在「仅看译文」下会同时显示原文和译文；原来只显示译文，缺了代码。

**最脆弱的假设**：公式容器的类名就是上面这些。遇到别的公式库，里面若有 `<math>`，译文可能只带上看不见的那一层；没有 `<math>` 的按普通文字处理，与现在一样。

测试：
- 单测用 `createElementNS` 建节点并断言 `tagName` 为小写，避免 happy-dom 掩盖问题。覆盖：新增的三个判断函数、占位、行内合并与独立成行分段、`aria-hidden` 与 `role="img"` 的 svg 不分段、`math[display="block"]` 外包行内容器时分段、链接清理（`https` 保留、`javascript:` 的 `xlink:href` 删除、`<use>` 与 `<image>` 的引用保留）、丢占位后不隐藏原文、语言采样、选区域。
- e2e 新增 `tests/e2e/formula.e2e.test.ts` 与 fixture，结构用原型里的那一套：发出的文字、`<svg>` 内没有 `et-tr`、译文里公式宽度不为 0、丢占位后的「仅看译文」、指针在公式上按住翻译。
- 分段、占位、兜底和链接这几类用例先在旧代码上确认失败。

### 实施记录（2026-12-22，#117）

按方案实现，单测 `src/content/*.test.ts` 与 `tests/e2e/formula.e2e.test.ts` 先在旧代码上确认失败。`check` 审查（安全、对抗两位独立审查者）又找到几处方案没想到的问题，一并修复：

| 问题 | 处理 |
| --- | --- |
| 公式变了、句子没变时，译文里还是旧公式：发送的文本恒为 `<t0/>`，而重扫只比文本 | `Segment.digest` 加入空标记的内容；重扫时文本相同、digest 不同的段落沿用原单元，换上页面当前的公式，译文从内存取出、原地替换（`redraw`），不重新请求。插入译文时也取页面当前的公式（`reread`）。公式内部的变化从公式的父元素重扫。行内 `code` 原来就有同样问题，一起修好 |
| 只有公式不同的句子共用「反复插回」计数，第 4 段起不再恢复 | 计数改按 digest |
| 指针在图表或图标上时，选区域、按住翻译没有反应 | 与公式一样从父元素找起（`figureAround`） |
| 丢了带 `<title>` 的图标也算丢内容 | svg 不算 |
| 表单里有 `name="matches"` 的控件时，`form.matches` 被遮住，整页扫描报错 | 改用 `Element.prototype.matches.call` |

前三轮 `check` 都有新问题，集中在「译完后公式又变了」这一处：先后出现动画图标让译文一直不显示、等待期间重复请求、行内片段的译文消失、每次更新都重新淡入。最后的做法是上表第一行的原地替换，不重新登记段落，也不重播淡入。用户同意后加审了第 4 轮，没有新问题。

未改：6 种占位前缀都被网页正文占用时，公式文字会随句子发出（行内 `code` 一直如此），正常网页碰不到。

## PR 2：三个小修复（A2、A4、A5）

分支 `fix/key-save-password-gemini`，从合并 PR 1 后的 `main` 切出；两个 PR 互不依赖。

| 问题 | 改动 | 测试 |
| --- | --- | --- |
| A2 | `EngineItem.tsx:379-405`：输入框和「显示」按钮都带 `data-keep-key`，共用一个失焦处理函数：焦点移到另一个就不处理，否则 `saveKey()` | `engine-item.test.ts`：显示按钮 → 外部保存一次（旧代码失败）；输入框 → 显示按钮不保存；输入框 → 外部保存一次；空草稿不保存；回车保存一次 |
| A4 | `target.ts:23`：排除表加 `current-password`、`new-password` | `target.test.ts`：`type=text` 加这两个值时拒绝，含 `section-x new-password` 这种多词写法 |
| A5 | `gemini.ts`：单段文本模式下，流结束时没见过 `finishReason: STOP` 就抛 `interruptedError()`，不产出最终译文 | `gemini.test.ts`：没有结束标记、以 `OTHER` 结束都报中断；`STOP` 正常返回；已有文本用例补上 `STOP` |

- A4 只认网页自己标明的密码框。没标 `autocomplete` 又把类型改成 `text` 的识别不了。用户主动选中已显示的密码、再右键「翻译选中文字」也照常发送，这是对选中文字的明确操作。两条都记入 `known-issues.md`。
- A5 的 `OTHER`、`LANGUAGE` 等结束原因也按可重试的中断处理，最多多发一次请求。
- A5 不改整页批量模式：`decodeLlmOutput` 已校验 JSON 是否闭合、条数和序号是否一致。

### 实施记录（2026-12-22，#118）

按方案实现。三处的单测和 `tests/e2e/ui.e2e.test.ts` 的「saves an API key once the focus is past "Show"」都先在旧代码上确认失败；A2 在真实 Chrome 里用键盘和鼠标各走一遍。`check` 审查（安全、对抗两位独立审查者）没有发现严重问题，按意见又改了两处：

| 问题 | 处理 |
| --- | --- |
| 点「显示」后切到别的窗口或标签页核对，回来时内容已被清空，没法继续对照 | 离开窗口时照样保存，但内容留在原处、保持可见（这时按钮虽然失焦，`document.activeElement` 仍是它）。中间试过离开窗口时不保存，第 2 轮审查指出这样填完密钥直接去网页翻译会报未配置，已改掉。焦点在输入框时照旧保存并清空 |
| 保存还没返回时继续输入，新内容会被清掉（原有问题） | 返回后只清空与已保存值相同的草稿 |

未改：
- 保存返回之前经过「显示」再离开，或切走窗口再回来离开，会用同一个值多存一次，没有害处。
- 升级前已经缓存的 Gemini 半截译文，最多 7 天后随缓存过期。

## A6 的处理

审查文档状态写「不做：Chrome 不允许」，`docs/known-issues.md` 记下原因；`ServicesPage.tsx:55` 的注释改成真实原因，随 PR 2 提交。

## 验证与回滚

- 每个 PR：`npm run check`、整套 e2e、`check` skill 循环到没有问题；再更新 CHANGELOG、审查文档状态列、HANDOFF、known-issues，以及受影响的 README 内容。
- 手验：PR 1 看一篇带公式的维基百科文章、一个用 KaTeX 或 MathJax 的页面和一个带图表的页面，双语与「仅看译文」都看；PR 2 输入密钥后按两次 Tab，刷新后密钥仍在。
- 回滚：直接 revert，两个 PR 都没有数据迁移。A1 之后带公式的句子原文变了，会重新翻译一次，不影响旧缓存。

## 方案审查记录

第 1 轮（独立子代理，2026-12-22）：需修改。2 条阻断、5 条应改、5 条建议，处理如下。

| 意见 | 处理 |
| --- | --- |
| 阻断：漏了 MathJax 2 的 CHTML、SVG 输出 | 采纳，加入选择器 |
| 阻断：块级 svg 不再分段 | 采纳；`aria-hidden` 的除外，保持旧行为 |
| 应改：维基百科一个公式占 4 个标签 | 采纳，加入选择器 |
| 应改：丢占位后「仅看译文」缺公式 | 采纳，并扩大到行内 `code` 等带文字的元素 |
| 应改：A2 写法过不了 lint | 采纳，改为共用处理函数 |
| 应改：右键「翻译选中文字」绕过密码框排除 | 改窄目标，记入 known-issues |
| 应改：`sanitizedClone` 转大写弊大于利 | 采纳，改为按 URL 判断 |
| 建议：指针在公式上时没反应、插入点、语言采样、A5 说明、补测试 | 全部采纳 |

第 2 轮（同一审查者，只审增量）：需修改。没有阻断，2 条应改、3 条建议，处理如下。

| 意见 | 处理 |
| --- | --- |
| 应改：`role="img"` 的块级 svg 把句子拆开 | 采纳，凡是旧代码按标记跳过的都不分段 |
| 应改：`dom-contract.md` 漏更新 | 采纳，列入 PR 1 |
| 建议：svg 里的内嵌图片被清掉 | 采纳，只检查链接元素 |
| 建议：维基百科独立成行的公式不再分段 | 采纳，按 `math[display="block"]` 判断 |
| 建议：A2 的实测对应旧写法 | 采纳，已注明并要求重测 |

第 3 轮（只审增量）：通过，没有新问题。
