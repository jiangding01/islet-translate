# M4 真机验收：交给 Codex 的执行清单

> 状态：可自动化的部分已于 2026-12-07 跑完，本文留作记录。E1-2 的 Slate、Draft.js 提示已由 #105 修正，C-5 不是缺陷（见第 5 节）；「无法验证」和第 3 节的用例仍待用户手验，以 `HANDOFF.md` 为准。

> 来源：`docs/plans/` 下 M4 各子批次方案的「真机验收」一节（m4a、m4b、m4c、m4d、m4e1、m4e2、m4f），共 39 条。
> 用例编号：A＝思考与额外参数，B＝翻译风格，C＝术语库，D＝术语导入导出，E1＝输入翻译，E2＝润色，F＝首次安装引导；数字与原方案的序号一致。
> 分工：第 2 节由 Codex 用 computer use 在这台 Mac 上执行（第一阶段不需要密钥，第二阶段需要用户先配好密钥）；第 3 节 Codex 做不了，由用户自己验。

## 0. 给 Codex 的规则（必须遵守）

1. **只在专用的测试 Chrome 配置里操作**，不要碰用户日常用的 Chrome 配置（里面有真实的术语库和设置，D4 会清空词库）。
2. **不输入任何密钥、密码，不登录任何网站。** 需要密钥的用例放在第二阶段，由用户事先在测试配置里填好。
3. **不在公开网站上发布内容**：只在 playground、示例页和本地页面上测试，不点任何站点的「发送」「Comment」「Submit」。
4. 不改仓库里的代码和配置，只把结果写进本文第 4 节。发现问题时如实记录现象，不要尝试修复。
5. 每条用例都要截图，保存到 `/tmp/islet-m4-acceptance/`，文件名用用例编号开头（如 `E1-2-lexical.png`）。
6. 结论只有三种：**通过**、**不通过**（写清现象与复现步骤）、**无法验证**（写清卡在哪里）。不确定时如实写「无法验证」，不要猜。

## 1. 准备环境

```bash
cd /Users/jiangding/islet-translate
npm run build                      # 必须用生产构建，开发构建的 manifest 权限不同
mkdir -p /tmp/islet-m4-acceptance
open -na "Google Chrome" --args --user-data-dir=/tmp/islet-m4-profile --no-first-run
```

- 在新打开的 Chrome 窗口里进 `chrome://extensions`，打开「开发者模式」，点「加载已解压的扩展程序」，选 `/Users/jiangding/islet-translate/.output/chrome-mv3`。**加载那一刻就是 F 组的起点，先读完 F 组再加载。**
- 本地测试页（E1 的原生输入框和 `contenteditable` 用）：另开一个终端执行 `python3 -m http.server 8765 --directory /Users/jiangding/islet-translate/tests/fixtures`，然后访问 `http://localhost:8765/e2e-input.html`。
- 后台请求怎么看：`chrome://extensions` → 译屿 → 「Service Worker」链接 → DevTools 的 Network 面板。Google 翻译的请求发往 `translate.googleapis.com`。
- 设置页的各页地址：`#general` 通用、`#services` 翻译服务、`#styles` 翻译风格、`#glossary` 术语库。
- 快捷键（macOS）：翻译整页 `⌃⇧A`、翻译选中文字 `⌃⇧S`、指令台 `⌃⇧K`、输入翻译 `⌃⇧I`（⌃ 是 Control 键，不是 Command）。

## 2. Codex 执行的用例

### 第一阶段：只用默认的 Google 引擎，不需要密钥

#### F 首次安装引导（先做，依赖「刚安装」这个时刻）

| 编号 | 步骤 | 预期 |
| --- | --- | --- |
| F-1 | 加载扩展，记下欢迎页出现的时刻和示例译文出现的时刻 | 加载后自动打开欢迎页（地址带 `?welcome`）；30 秒内出现示例译文。记录实际秒数 |
| F-2 | 在欢迎页改目标语言（如改成日文）；再打开设置页 `#general` | 示例重新翻译；设置页的目标语言已同步成新值 |
| F-3 | 对照 `chrome://extensions/shortcuts`；在那里清空「翻译选中文字」的快捷键，再刷新欢迎页 | 欢迎页列的三条快捷键与 shortcuts 页一致；清空后那一条显示「未设置」并有「去设置快捷键」 |
| F-4 | 扩展未固定到工具栏时看欢迎页；再点工具栏拼图图标把译屿固定 | 未固定时有「固定到工具栏」提示；固定后提示立即消失 |
| F-5 | 在 `chrome://extensions` 点译屿的「重新加载」 | 不再打开新的欢迎页 |
| F-6 | 欢迎页保持打开，从工具栏弹出面板点「打开设置」；再在普通网页按 `⌃⇧K` 打开指令台，从指令台打开设置 | 两次都另开一个设置页，欢迎页保留不被替换 |
| F-7 | 把窗口拉窄到小于 480px 看欢迎页；在欢迎页 DevTools 的 Rendering 面板把 `prefers-color-scheme` 模拟成 dark（不要改系统设置）；目标语言选日文 | 窄窗口和暗色下排版不乱、文字可读；日文示例译文按日文字形显示（不是中文字形） |

做完 F-3 后把清空的快捷键恢复成 `⌃⇧S`。

#### C 术语库（Google 部分）

| 编号 | 步骤 | 预期 |
| --- | --- | --- |
| C-1 | 术语库加 `Sonnet`，译文留空（保持原样），勾「区分大小写」；翻译一篇同时出现「Sonnet」和小写「a sonnet」的英文页面（如 Anthropic 关于 Claude Sonnet 的文章，或搜一篇） | 「Sonnet」在译文里保持原样；「a sonnet」仍被正常翻译 |
| C-2 | 加 `pull request → 拉取请求`；翻译一篇多次出现 pull request 的英文页面（如 GitHub Docs 讲 pull request 的页面） | 译文统一用「拉取请求」 |
| C-4 | 加 `GitHub`（保持原样）；打开 Service Worker 的 Network 面板并清空，再翻译一个导航栏有「GitHub」链接的页面 | 导航栏的「GitHub」不加译文；Network 里找不到只翻「GitHub」这个词的请求（可在请求参数里搜索确认） |
| C-5 | 用 Google 引擎，在网页上划选一段含术语的多行文字，用划词翻译 | 卡片保持原文的分行；术语按设定显示 |
| C-6 | 先完整翻一次某个页面；然后在术语库改一条与该页面无关的术语；刷新页面重翻 | 译文瞬间出现（命中缓存）；Network 里没有新的翻译请求 |

#### D 术语导入导出（Mac 上能做的部分）

| 编号 | 步骤 | 预期 |
| --- | --- | --- |
| D-3（Mac 部分） | 术语库加几条词，其中一条原文以 `=` 开头（如 `=SUM(A1)`）；导出 CSV，用 Numbers 打开（装了 Excel for Mac 就用 Excel）；改两行译文后另存为 CSV，再导入 | 打开时中文没有乱码；`=SUM(A1)` 显示为文字而不是公式计算结果；导入预览里改过的两行显示为「覆盖」，并显示「旧 → 新」 |
| D-4 | 导出 JSON；在设置页逐条删除或清空全部术语；再导入刚才的 JSON | 词库完全恢复（条数和内容与导出前一致） |
| D-5 | 用脚本生成一个 495 条的 CSV（两列：原文、译文，词互不相同）导入；再生成一个 10 条新词的 CSV 导入 | 第一次导入成功；第二次被拦下，提示超过 500 条上限 |
| D-6 | 打开导入对话框，从访达把一个文件拖到对话框外面的页面区域松手 | 页面不跳转（不会打开那个文件） |

D-5 做完后清空术语库，避免影响后面的用例。

#### E1 输入翻译

| 编号 | 步骤 | 预期 |
| --- | --- | --- |
| E1-1（macOS） | 在本地测试页的输入框里写一段中文，按 `⌃⇧I` | 整框译成英文；页面和 Chrome 没有其他反应（没有打开开发者工具等） |
| E1-2 | 在下面每个地方做一遍「写一段中文 → 翻译 → `⌘Z` 撤销 → 再翻译 → 点气泡上的『还原』」：本地测试页的 `textarea` 和 `contenteditable`；任意网站的搜索框（只输入不回车）；Lexical playground（playground.lexical.dev）、ProseMirror 示例（prosemirror.net/examples/basic）、Slate 示例（slatejs.org/examples/richtext）、Draft.js 首页示例（draftjs.org）、Quill 2 首页示例（quilljs.com）；再找一个仍在用 Quill 1.x 的页面 | 每个地方要么写回成功，要么显示「复制译文」或「只改了一部分」。**不允许出现两份译文，也不允许原文被清空却没有提示。** 每个编辑器分别记录结果 |
| E1-4 | 按 `⌃⇧I` 后、译文回来前继续打字 | 译文不写回，输入框保留新打的字 |
| E1-5 | 依次让气泡出现「还原」「复制译文」「重试」三个按钮（「重试」可在 DevTools 的 Network 面板把网络设为 Offline 后触发），逐个点 | 每个按钮都点得到；点完输入框仍有焦点 |
| E1-6 | 在 CodePen 任意一个带 textarea 的公开 pen 的预览区（iframe 内）的 textarea 上右键，选「翻译此输入框」 | 出现「不支持 iframe」一类的提示，不写入 |
| E1-7 | 在输入框里选中一段文字再右键 | 「翻译选中文字」和「翻译此输入框」都在，被收进「译屿 ›」子菜单。截图记录样子 |
| E1-3（尝试） | 切换到简体拼音输入法（如系统已启用），在输入框里打拼音、候选框未上屏时按 `⌃⇧I` | 不翻译，也不打断拼音组合。**切换不了输入法就标「无法验证」，转给用户** |

#### E2 润色（Google 部分）

| 编号 | 步骤 | 预期 |
| --- | --- | --- |
| E2-1 | 在输入框上右键；再选中一段文字后右键 | 出现「译屿 ›」子菜单，里面有「翻译此输入框」「润色此输入框」；有选区时三项都在。截图记录 |
| E2-3 | 默认引擎是 Google 时点「润色此输入框」，再点气泡里的「去设置」 | 提示「润色需要 AI 服务」；「去设置」打开设置页的翻译服务页 |
| E2-5 | 抽查 E1 的三项：翻译、还原、写不回（在 Lexical 之类写不回的编辑器上） | 与 E1 结果一致，没有因润色功能受影响 |

### 第二阶段：需要密钥（用户先在测试配置里填好再开始）

开始前确认：用户已在 `/tmp/islet-m4-profile` 这个配置的设置页 `#services` 里填好了以下服务的密钥，并告诉你哪些可用。**没配的服务，对应用例标「无法验证：未配置密钥」。** 不要自己去找或输入密钥。

用户目前没有 OpenAI 官方密钥，只有第三方的 OpenAI 兼容服务（中转）。同一个第三方密钥由用户配在两处：
- 内置 OpenAI：把接口地址改成第三方地址（用于 A-1b、A-2）；
- 一个自定义服务：填同样的地址和密钥（用于 A-2、B、C-3、E2）。

第二阶段的 AI 用例（B、C-3、E2）默认用这个自定义服务。

| 编号 | 需要的服务 | 步骤 | 预期 |
| --- | --- | --- | --- |
| A-1a | OpenAI 官方（`gpt-5-mini`） | **用户暂无官方密钥，直接标「无法验证：无 OpenAI 官方密钥」，不要执行** | — |
| A-1b | 内置 OpenAI，接口地址是第三方 | 把默认引擎切到 OpenAI，模型填 `gpt-5-mini`（第三方不支持就换它支持的 GPT-5 系列模型）；翻译一段，在 Service Worker 的 Network 里看请求体 | 请求体里**没有** `reasoning_effort`（思考档位只对官方地址 `https://api.openai.com/v1` 下发）；翻译正常。同时记录设置页里 OpenAI 详情是否显示「思考模式」开关 |
| A-1c | Gemini（2.5 Flash 或 3.x Flash，用户有密钥才做） | 把默认引擎切到 Gemini；思考模式关、开各翻译同一篇文章一次，记录首段译文出现的秒数；点「测试连接」；在 Network 里看请求体的 `thinkingConfig` | 关思考时首段明显更快；测试连接成功。**记录 `thinkingLevel` 的实际取值和大小写**（`MINIMAL` / `LOW`）或 `thinkingBudget` 的值 |
| A-2 | 自定义服务与内置 OpenAI（第三方地址） | 两处的「额外请求参数（JSON）」分别填 `{"temperature": 0.2}`，测试连接并翻译一段，在 Network 里确认请求体带上了 `temperature`；再填 `{"a":` 这样的非法 JSON | 合法时测试连接和翻译正常，请求体含 `"temperature": 0.2`；非法时当场提示、不能保存、测试连接按钮不可用 |
| B-1 | 任一 AI 服务 | 风格选「通用」，先翻译一个页面；刷新后再翻译同一个页面 | 第二次瞬间出现，Network 里没有新请求 |
| B-2 | 同上 | 风格选「技术文档」，翻译一篇带代码块和命令的技术文章 | 代码、命令、文件路径原样保留 |
| B-3 | 同上 | 分别用「通用」和「文学意译」翻译同一段小说（如古登堡计划上的公版小说），各截图 | 「文学意译」仍是一段一段陆续出现，不是整批一起出现；原文里的链接、加粗在译文中还在。两种风格的译文截图并排保存，供用户判断风格差异 |
| B-4 | 同上 | 添加自定义风格「译文简洁，多用短句」，选中后翻译一段；再删除这个风格 | 能翻译出结果（截图留给用户判断效果）；删除后设置页的当前风格回到「通用」 |
| C-3 | 任一 AI 服务 | 默认引擎切到 AI 服务，重复 C-1、C-2 | 结果与 Google 一致 |
| E2-2 | 任一 AI 服务 | 中文、英文、日文各写一段有小错误的文字，其中带换行、一个链接和一个 `@某人`，分别润色 | 结果语言与原文一致；换行、链接、`@提及` 都保留 |
| E2-4 | 同上 | 写一段已经很通顺的英文，润色 | 显示「已经很通顺」，或只有极小改动 |

## 3. 用户自己验的用例

| 编号 | 为什么 Codex 做不了 | 怎么验 |
| --- | --- | --- |
| D-1 | 需要 Windows Excel | Windows Excel 新建「原文、译文」两列，分别另存为「CSV UTF-8」和普通「CSV」（中文系统下是 GB18030），各导入一次，预览都正确 |
| D-2 | 需要 Windows Excel | Excel 另存为「Unicode 文本」（UTF-16 TSV）后导入，能正确识别 |
| D-3（Windows 部分） | 需要 Windows Excel | 导出的 CSV 用 Windows Excel 打开，没有乱码、公式字符开头的词不被执行 |
| E1-1（Windows / Linux） | 需要 Windows 或 Linux | `Alt+Shift+Y` 生效，且不与页面或 Chrome 冲突 |
| E1-2（GitHub） | 需要登录，Codex 不登录 | 在自己仓库的 issue 评论框里翻译、撤销、还原，用「Preview」看效果；要发就发在自己的测试 issue 里 |
| E1-3 | 输入法组合（Codex 尝试失败时） | 拼音候选框未上屏时按 `⌃⇧I`：不翻译、不打断组合 |
| E1-8 | 要听读屏声音 | 开 VoiceOver（`⌘F5`），翻译一个输入框，能听到「已翻译」 |
| F-8 | 需要真人试用 | 按 UI 规范 4.1 找人试用，或以你自测为准 |
| B-3、B-4（效果判断） | 主观判断 | 看 Codex 并排保存的截图：「文学意译」是否更意译、更自然；自定义风格的效果能否感觉到 |
| 第二阶段前置 | 密钥只能你自己填 | 在测试配置 `/tmp/islet-m4-profile` 的设置页 `#services` 里，把第三方密钥同时配到「内置 OpenAI（接口地址改成第三方）」和「一个自定义服务」；有 Gemini 密钥也一并填上；再让 Codex 开始第二阶段 |
| A-1a | 没有 OpenAI 官方密钥 | 以后拿到官方密钥时补验：`gpt-5-mini` 关思考时首段明显更快，开思考时变慢，测试连接成功 |

## 4. 结果（Codex 填写）

| 编号 | 结论 | 现象与证据（截图文件名、数值） |
| --- | --- | --- |
| F-1 | 通过 | 在专用配置中卸载后重新加载生产构建。22:40:14.575 发起加载，约 0.22 秒后观察到自动打开的 `?welcome` 标签，约 1.12 秒后出现简体中文示例译文。截图 `F-1-welcome.png`、`F-1-translation.png`。 |
| F-2 | 通过 | 欢迎页切到日本語后示例重新翻成日文，`#general` 的目标语言同步为日本語。截图 `F-2-japanese-result.png`、`F-2-general-japanese.png`。 |
| F-3 | 通过 | 欢迎页三条快捷键与 Chrome 快捷键页一致。清空划词快捷键并刷新后显示「未设置 · 去设置快捷键」，已恢复为 `⌃⇧S`。截图 `F-3-shortcuts-before.png`、`F-3-welcome-cleared.png`、`F-3-shortcuts-restored.png`。 |
| F-4 | 通过 | 通过 Chrome 的扩展固定配置先取消固定，再恢复固定。在同一欢迎页上，提示随固定状态出现、消失，两次观察间均未刷新。工具栏拼图菜单的点击路径未覆盖。截图 `F-4-unpinned.png`、`F-4-pinned.png`。 |
| F-5 | 通过 | 在扩展管理页点击「重新加载」，原扩展页关闭，标签列表未新增 `?welcome`。截图 `F-5-after-reload.png`。 |
| F-6 | 无法验证 | 从实际工具栏弹出面板打开了独立设置页，原欢迎页保留。自动化发送 `⌃⇧K` 未能触发 Chrome 的原生快捷键。通过扩展后台消息可以补开指令台，但未完成指令台的设置入口验证。截图 `F-6-toolbar-popup.png`、`F-6-popup-settings.png`、`F-6-palette-attempt.png`。 |
| F-7 | 通过 | 把欢迎页视口模拟为 420px，模拟系统偏好 dark。正文、控件和底部按钮可读，无横向溢出，日文示例可见，译文节点 `lang=ja`。截图 `F-7-420px-dark-japanese.png`。 |
| C-1 | 通过 | 在本地英文测试页，区分大小写的 `Sonnet` 在中文译文中保留英文，小写 `a sonnet` 翻为「一首十四行诗」。截图 `C-1-term.png`、`C-1-translation.png`。 |
| C-2 | 通过 | 本地英文测试页的四处 `pull request` 均译为「拉取请求」。截图 `C-2-translation.png`。 |
| C-4 | 通过 | 导航的单词链接 GitHub 无译文。后台在翻译操作期间发出 1 次 Google 请求，提交的是标题和正文两段，未单独提交 GitHub。截图 `C-4-navigation.png`，请求证据 `C-4-network.json`。 |
| C-5 | 不通过 | 复现时设 `pull request → 拉取请求`，在英文网页上连续划选两个独立段落（分别以 “A pull request makes it easy…” 和 “Please read the notes…” 起头），点划词小点。原选区有段落换行，Google 卡片将两段译文拼成一个段落，只按卡片宽度折行。两处术语替换正确。截图 `C-5-selection-result.png`。 |
| C-6 | 通过 | 首次翻译有 1 次 Google 请求。将与此页无关的 GitHub 改为区分大小写，刷新后重译，约 0.60 秒即观测到全部相同译文（含自动化打开弹出面板的耗时），Google 新请求数为 0。截图 `C-6-first.png`、`C-6-cached.png`，请求证据 `C-6-network.json`。 |
| D-3（Mac） | 无法验证 | Excel 自动化打开文件超时，未完成用 Excel 编辑并另存的往返。另用脚本编辑导出的 CSV，预览确认两条「覆盖」及「旧 → 新」均正确，导出文件中等号开头的词带文本转义。截图 `D-3-export.png`、`D-3-overwrite-preview.png`。 |
| D-4 | 通过 | 导出 5 条术语 JSON，逐条删除至空，再导入恢复 5 条。复导出的 JSON 与备份解析结果完全一致，含目标语言和大小写设置。截图 `D-4-empty.png`、`D-4-restore-preview.png`、`D-4-restored.png`。 |
| D-5 | 通过 | 已有 5 条时成功导入 495 条，达到 500 条。追加 10 条被拦截，提示「导入后共 510 条，超过 500 条上限」。验后已清空 500 条测试术语。截图 `D-5-495-imported.png`、`D-5-10-rejected.png`、`D-5-cleanup.png`。 |
| D-6 | 通过 | 通过 Chrome 调试接口从视口左侧向对话框卡片外投放本地 CSV。Chrome 将该文件放下事件标为可信，事件被取消，设置页地址未变，对话框仍打开。Finder 拖动路径未覆盖。截图 `D-6-outside-drop.png`。 |
| E1-1（macOS） | 无法验证 | 自动化发送 `⌃⇧I` 未调用 Chrome 的原生快捷键。通过扩展后台的输入翻译消息补验，整框正常写回英文，焦点保留。截图 `E1-1-shortcut-attempt.png`、`E1-1-content-writeback.png`。 |
| E1-2 | 不通过 | 从扩展后台调用生产输入翻译消息，写回与气泡还原均用实际编辑器复核。以下结论逐个记录。<br>本地 textarea：**通过**。翻译、撤销、再次翻译和气泡还原成功。截图 `E1-2-textarea-restore.png`。<br>本地 contenteditable：**通过**。四步均成功。截图 `E1-2-contenteditable-restore.png`。<br>Google 搜索框：**通过**。四步均成功，未提交搜索。截图 `E1-2-search-restore.png`。<br>Lexical：**通过**。四步均成功。截图 `E1-2-lexical-restore.png`。<br>ProseMirror：**通过**。输入后等约 1.45 秒再翻译，整个流程复测成功。截图 `E1-2-prosemirror-recheck-restore.png`。<br>Slate：**不通过**。在示例编辑区全选原内容，输入「请在下周二上午十点之前确认会议室的预订。」，等约 1.45 秒再调用翻译。气泡显示「⌘Z 也能撤销」，按 `⌘Z` 后却恢复示例模板的多个段落，末尾仍是英文译文，未恢复刚输入的中文。重新执行翻译后点气泡「还原」可恢复中文。截图 `E1-2-slate-recheck-undo.png`、`E1-2-slate-recheck-restore.png`。<br>Draft.js：**不通过**。用相同中文与间隔复测，译文成功写入，气泡显示「⌘Z 也能撤销」，按 `⌘Z` 后英文完全未变。重做后气泡「还原」可以恢复中文。截图 `E1-2-draftjs-recheck-undo.png`、`E1-2-draftjs-recheck-restore.png`。<br>Quill 2：**通过**。四步复测成功。截图 `E1-2-quill2-recheck-restore.png`。<br>Quill 1.3.7：**通过**。实测本地加载 Quill 1.3.7 的示例，四步复测成功。截图 `E1-2-quill1-recheck-restore.png`。各步文字与焦点见 `E1-2-results.json`。 |
| E1-3 | 无法验证 | 工具未能在专用测试窗口切换系统简体拼音并保持未上屏的候选状态，按清单跳过。截图 `E1-3-ime-unavailable.png`。 |
| E1-4 | 通过 | 通过扩展后台的输入翻译消息触发。在气泡显示「正在翻译」时继续输入「另外请保留修订记录」。复测观察到 Google 请求随后取消（`net::ERR_ABORTED`），输入框保留原文和新增文字，没有写入译文。截图 `E1-4-after-response.png`，时序 `E1-4-recheck.json`。 |
| E1-5 | 通过 | 三种气泡按钮可点击。「还原」恢复中文且焦点仍在 textarea，「复制译文」显示「已复制」且焦点仍在拒绝写入的编辑器，断网时出现「重试」，恢复网络点击后写回英文且焦点仍在 textarea。截图 `E1-5-restore-after.png`、`E1-5-copy-after.png`、`E1-5-retry-offline.png`、`E1-5-retry-recovered.png`。 |
| E1-6 | 无法验证 | CodePen 返回 Cloudflare 真人验证，未进入公开 pen 的 iframe 菜单。用本地 iframe 和扩展后台正常消息补验，出现「暂不支持网页内嵌框架里的输入框」，原文未改。截图 `E1-6-codepen-attempt.png`、`E1-6-local-iframe.png`。 |
| E1-7 | 无法验证 | 选中 textarea 文本并右键，可以确认有「译屿」子菜单入口。未能在专用窗口展开 macOS 原生子菜单，无法核对内部项目。截图 `E1-7-context-menu.png`。 |
| E2-1 | 无法验证 | 右键截图显示「译屿」入口，未能在专用窗口展开 macOS 原生子菜单，无法逐项核对选中和未选中状态。截图 `E2-1-unselected-menu.png`、`E2-1-selected-menu.png`。 |
| E2-3 | 通过 | 默认 Google 时通过扩展后台的润色消息触发，气泡显示「润色需要 AI 服务」。点实际气泡按钮「去设置」，新开 `#services`。原生菜单入口另见 E2-1。截图 `E2-3-google-polish.png`、`E2-3-services.png`。 |
| E2-5 | 通过 | 实测 textarea 翻译、气泡还原均成功。Lexical 本次可写回，改用本地明确拒绝写入的 contenteditable 补验，显示「这个输入框不接受写入」与「复制译文」，原文保留。截图 `E2-5-translation.png`、`E2-5-restore.png`、`E2-5-writeback-fallback.png`。 |
| A-1a | 无法验证：无 OpenAI 官方密钥 | |
| A-1b | 无法验证 | 本轮只确认了内置 DeepSeek；未配置用于本用例的内置 OpenAI 兼容连接。 |
| A-1c | 无法验证 | 未配置 Gemini 密钥。 |
| A-2 | 无法验证 | 自定义 Kimi（`kimi-k2.6`）补验。原参数下正常翻译，HTTP 200。测试连接与翻译请求都携带清单指定的 `temperature: 0.2`，服务端拒绝请求（HTTP 400，明确提示此模型只允许 `0.6`）。用 `0.6` 对照，两个请求都携带该值，页面正常出译文。非法 JSON 当场标红，测试连接禁用。复测后已恢复原额外参数。内置 OpenAI 部分仍未配置，A-2 整条保留「无法验证」。截图 `A-2-kimi-baseline.png`、`A-2-kimi-translation.png`、`A-2-kimi-invalid.png`、`A-2-kimi-06-translation.png`。 自定义第三方服务（`gpt-5.4-mini`）复测通过：连接测试（1141 ms）与整页翻译均正常，两个实际请求都携带 `temperature: 0.2`；非法 JSON 当场标红并禁用测试连接。已恢复原额外参数。截图 `A-2-openai-connection.png`、`A-2-openai-translation.png`、`A-2-openai-invalid.png`。 |
| B-1 | 通过 | DeepSeek 通用风格首次有 1 个翻译请求。刷新重译时，约 597 毫秒观察到相同的三段译文（含工具栏面板操作），新请求数为 0。截图 `B-1-first.png`、`B-1-cached.png`。 |
| B-2 | 通过 | 技术文档风格的本地样页中，译文保留行内命令 `npm run build` 和路径 `/var/log/islet.log`，原两行代码块完整。截图 `B-2-technical.png`。 |
| B-3 | 通过 | 同一段公版《爱丽丝梦游仙境》在通用、文学意译下均保留粗体和链接。文学意译的可见译文单元依次为 0、1、3、4 个，分批出现。并排截图 `B-3-comparison.png`，左侧通用，右侧文学意译。 |
| B-4 | 通过 | 新增「简洁短句 M4」，说明填写「译文简洁，多用短句」。选中后译文正常写回，删除后当前风格回到通用。截图 `B-4-custom.png`、`B-4-deleted.png`。 |
| C-3 | 通过 | DeepSeek 保留区分大小写的 Sonnet，小写 a sonnet 仍译作「一首十四行诗」。四处 pull request 均译作「拉取请求」。已删除两条临时测试术语。截图 `C-3-sonnet.png`、`C-3-pull-request.png`。 |
| E2-2 | 通过 | 通过扩展后台润色消息触发生产流程。中、英、日文均纠正了错误，保留各自原语言、显式换行、链接和 @ 提及。截图 `E2-2-zh.png`、`E2-2-en.png`、`E2-2-ja.png`。 |
| E2-4 | 通过 | 通过同一润色路径处理通顺英文，显示「已经很通顺，不用改」，输入内容逐字一致。截图 `E2-4-fluent.png`。 |

## 5. 复测（Claude，2026-12-07，LCU 真实键鼠 + Chrome for Testing 149 + 生产构建）

| 编号 | 结论 | 现象 |
| --- | --- | --- |
| C-5 | 不是缺陷，是验收预期与 M3a 设计冲突 | 在**术语库为空**的全新配置里划选两段，卡片同样把两段并成一段。原因是划词取文时只做空白规整，连续空白（含换行）合并为一个空格（`src/content/selection/open.ts` 的 `normalizeSelectionText`，方案 `m3a-selection.md` 第 26 行）。与术语、Google HTML 模式无关；M4-C 清单「卡片保持分行」的预期不成立 |
| E1-1（macOS） | 通过 | 真实按键 `⌃⇧I` 在 Slate、Draft.js 上都能触发输入翻译 |
| E1-2 Slate | 不通过（确认） | `slatejs.org/examples/richtext` 清空后输入中文，`⌃⇧I` 写回英文成功，气泡显示「⌘Z 也能撤销」。第 1 次 `⌘Z` 无可见变化，第 2 次退回示例模板，中文原文回不来 |
| E1-2 Draft.js | 不通过（确认） | 首页编辑器是脚本演示动画，不接受输入，改用本地 Draft.js 0.11.7（官方 UMD）。写回成功、气泡显示「⌘Z 也能撤销」，`⌘Z` 完全无反应；气泡「还原」能恢复中文 |
