# M4-F 首次安装引导

> 状态：方案第 2 稿，2026-11-30 用户批准（含「设计」原型、第 6 节新文案与「需要你确认的事」3 条，均按建议：做固定到工具栏提示、只在首次安装打开不加持久标志）；已实现（#102），见文末「实施记录」。
> - 第 1 稿经 Opus 对抗式审查，结论「改完再交用户」：5 条必须修改都已改，建议修改的处理见文末「审查记录」。
>
> 依据：
> - `docs/plans/m4.md`「F 首次安装引导」：只在 `onInstalled` 的 reason 为 install 时打开设置页欢迎页（总方案写作 `#welcome`，实现改为查询串 `?welcome`，见「与方案的偏差」第 10 条），更新不打开；一屏：选目标语言（默认跟随界面语言）→ 页内经后台把一段示例英文译出来（默认 Google，零配置）→ 三条提示（整页翻译快捷键、划词、指令台）；不强制配置密钥；e2e 处理「全新安装会多开一个欢迎页」；验收「欢迎页打开到看到译文不超过 30 秒」。
> - `docs/reviews/2026-11-13-ui-ux-design.md`「3.9 首次引导」「4.1 安装 → 第一次翻译」。其中「悬浮球」「`⌥A`」「首次访问外文页时悬浮球旁的一次性气泡」「样式点选」已被后续决定取代或不在本批范围，见「与既有约定的偏差」。
> - `docs/reviews/2026-11-13-final-plan.md` 第 139 行：onboarding、30 秒零配置首译为 M4 承诺项。
> - 调研：FluentRead（附录 A）、本仓库接入点（附录 B）、Chrome 官方文档与本机实验（附录 C）。

## 差异化
- **装完就看到一次真实翻译**：FluentRead 没有安装后的欢迎页，引导藏在弹出面板里，用户不点工具栏图标就看不到，也没有示例翻译。我们安装后主动打开一屏欢迎页，页面一打开就用默认的 Google 把一段示例译出来，这就是用户的「第一次成功翻译」，不需要任何配置。
- **快捷键写真实值**：提示里的快捷键直接读 Chrome 当前分配的键（用户改过、冲突没分配到都如实显示），而不是写死文档里的默认键。
- **提醒固定到工具栏**：译屿的主入口是工具栏图标，Chrome 默认把新扩展收在拼图菜单里。欢迎页读 `chrome.action.getUserSettings()`，没固定时提示一句，已固定就不说。
- **不打扰**：只在首次安装时打开一次，更新不打开；不弹多步向导、不要求登录、不展示 AI 服务配置。

## 设计
- **原型**：Design 画布「译屿 · Islet Translate 界面原型」新增「M4 首次引导」页的 `WelcomeF` 画板（https://claude.ai/artifact/GJTgsP7SFHmhP6M2SczwTp#artboard-WelcomeF）：亮色与暗色两版完整一屏，加三个状态小图（示例翻译中、翻译失败、已固定工具栏时不显示提醒）；右侧便签说明交互。
- **复用**：设置页的页面底色、字体、琥珀主题 token、品牌位（琥珀小点 + 「译屿」字标）、自定义下拉 `Select`、主按钮；示例译文按网页双语的「淡化」样式呈现（原文在上、译文在下一行、淡一档），与真实网页里的样子一致。
- **布局**（一屏，内容居中，最大宽 640px，不显示设置页侧栏）：
  1. 品牌位 + 一句标题「读懂任何网页，保留原文。」
  2. 「翻译成」+ 目标语言下拉（默认就是当前配置的目标语言，即跟随界面语言）。
  3. 示例卡片：一段示例原文 + 译文；改目标语言后重新翻译。
  4. 三条提示，每条「动作 + 当前快捷键（或『未设置 · 去设置快捷键』）」：
     - 翻译整页：快捷键 `translate-page`；
     - 翻译选中的文字：快捷键 `translate-selection`，并说明「或选中文字后点出现的小圆点」；
     - 打开指令台：快捷键 `open-palette`。
  5. 未固定到工具栏时一行提示：「点浏览器右上角的拼图图标，把译屿固定到工具栏，随时一键翻译。」
  6. 主按钮「开始使用」（关闭本页）；次要文字链接「更多设置」（跳到 `#general`）。
- **窄窗口**（宽 < 480px）：快捷键行改为动作在上、键帽在下；主按钮占满一行。
- **读屏与字形**：示例卡片的译文区 `aria-live="polite"`，失败信息 `role="alert"`；译文元素带 `lang={目标语言}`（否则日文会按简体中文字形显示），原文元素带原文的 `lang`。

## 方案

### 1. 打开时机（background）
- `background.ts` 新增一个独立的 `onInstalled` 监听（在 `defineBackground` 顶层同步注册，与 `rebuildMenus`、`load` 并列）：`details.reason === 'install'` 时 `tabs.create({ url: options.html?welcome })`（查询串而非 hash，理由见偏差第 10 条）。`update`、`chrome_update`、`shared_module_update` 都不打开。
- 不加「是否已引导」的持久标志：install 事件本身每次安装只来一次；用户卸载后重装再看一次欢迎页是合理的。
- `tabs.create` 不需要 `tabs` 权限（官方文档原文）；manifest 不改。

### 2. 欢迎页（options）
- `options/App.tsx`：新增独立的 `welcome` 标志（`location.search === '?welcome'`，页面加载时定下，hash 变化不影响）；**不复用 `page`**：`pageFromHash` 只管侧栏页面。`welcome` 为真时渲染 `<Welcome />`，这个提前返回放在**所有 hooks 之后**（`useTheme` 等照常生效，暗色才对）。不进 `Page` 联合与 `PAGES` 表（侧栏不出现「欢迎」），`pageFromHash` 不改。
- 「更多设置」用 `location.replace('options.html#general')`：整页重新加载、去掉查询串（不留历史记录，按后退不会回到欢迎页再发一次请求；之后 `openOptionsPage` 能复用这个标签）；离开欢迎页后 `document.title` 为 `options.title`。
- 新组件 `src/entrypoints/options/Welcome.tsx`（+ `welcome.module.css`）：
  - **目标语言**：`useConfig()` 读 `config.language.target`，下拉改动走 `patch([{ path: 'language.target', value }])`，写成功后才触发示例重译（后台试译读的是已保存的目标语言）。
  - **示例翻译**：复用后台的 `provider.test`（设置页「测试连接」那条消息，发送方守卫已放行 `options.html#…`，不写缓存，冷却键每次随机、不挡真实翻译）。`provider.test` 只看 draft，不读配置里的引擎，所以**固定发 `{ engine: 'google', baseURL: '', model: '' }`**（总方案「默认 Google，零配置」）：不随用户改过的默认引擎变，避免 AI 服务缺密钥报错、自定义服务的 `permission-missing`，也不花用户的付费额度；单测锁住。Google 端点在内置 origin 与 `host_permissions` 里，检查只调 `contains`，不会弹授权。`ProviderTestDraft` 新增可选 `sample?: string`（后台校验：字符串、非空、≤ 300 字符，否则 `invalid-payload`），不带时仍是 `Hello, world.`，现有「测试连接」不受影响。
  - **只采用最新一次结果**：每次请求带递增序号，结果回来时序号不是最新的就丢弃（`provider.test` 没有取消与排队，旧语言的请求可能晚于新请求返回，把卡片盖回旧语言）。
  - **示例原文**：目标语言不是英文时用一段英文；目标语言是英文时改用一段简体中文（英文译成英文没有意义）。两段都是写死的示例数据（不是界面文案），放在 `welcome-sample.ts`，中文那段加 `i18n-ignore: sample text` 注释。
  - **失败**：**不自动重试**（单次请求最长约 30 秒才到期，自动重试一次最坏要约 60 秒才看到失败）；失败时卡片里显示后台给的原因（`describeError`）+「重试」按钮，请求进行中时按钮禁用；不阻断页面其余部分。
  - **快捷键**：`browser.commands.getAll()` 读三个命令的 `shortcut`，原样显示 Chrome 返回的字符串（macOS 返回 `⌃⇧A` 这类符号，Windows/Linux 返回 `Alt+A`，不自己格式化）；为空时显示「未设置」+ 链接「去设置快捷键」（`tabs.create('chrome://extensions/shortcuts')`，同弹出面板的做法）。
  - **固定到工具栏**：`browser.action.getUserSettings()`（Chrome 91+，最低版本 130 满足）读 `isOnToolbar`，为 false 才显示提示；再监听 `action.onUserSettingsChanged`（Chrome 130+），用户固定后提示即时消失，组件卸载时 `removeListener`。调用失败或接口不存在时不显示提示。`wxt/browser` 的类型里是否已有 `onUserSettingsChanged`，实现时确认；没有就按官方文档补最小类型声明，**不要用 `any` 绕过**。
  - **开始使用**：`tabs.getCurrent()` 拿到本页标签再 `tabs.remove()`；拿不到时退回 `window.close()`。
- 页面 `<title>` 用 `options.welcome.title`；暗色跟随设置页现有的主题机制。

### 3. 后台体积
- `onInstalled` 监听约 0.08 KB，`sample` 参数解析与校验约 0.06 KB，合计约 0.15 KB；background 现在 66.19 / 67 KB，余约 0.8 KB，放得下，**不申请调预算**。
- options：欢迎页组件、样式、示例文字约 2–3 KB，余量约 47 KB。

### 4. e2e（「全新安装会多开一个欢迎页」）
本机实验已确认：全新配置下 `--load-extension` 首次加载，`onInstalled` 的 reason 就是 `install`（附录 C），所以**每个 e2e 用例启动时都会多开一个欢迎页**。不在产品代码里加「测试时不打开」的开关，改在 harness 里处理：
- **时序事实**（审查核对 `harness.ts`）：Chrome 在 CDP 连上之前就已加载扩展（`:420` 启动浏览器，`:604` 才 `setAutoAttach`），所以欢迎页多半在被 attach 之前就已经发出示例请求，此时 service worker 还没开 Fetch 拦截：第一次请求被 host-resolver 拦成 NOTFOUND，调度器约 1 秒后的重试可能被模拟服务接到；关掉欢迎页后，service worker 里这次请求照样会跑完。若不处理，现有 8 处 `google.count` 为 0 的断言与 `texts` 的精确断言都会偶发失败。
- **Google 模拟服务排除示例请求**：harness 从 `welcome-sample.ts` 导入两段示例原文，请求文本等于其中之一的，**不计入** `google.count`、`texts`、`targets`，另记在 `google.samples`（供欢迎页用例断言）。这是确定性的，不依赖时序。
- **关闭欢迎页**：启动流程里等待 URL 为 `chrome-extension://<id>/options.html?welcome` 的 page target（最多 5 秒，通常 attach 时已在），按 **targetId** 记下并 `Target.closeTarget`；然后用 `waitFor` 等到 `tabs.query({})` 只剩 1 个（`closeTarget` 返回时标签页可能还在结果里，不能只查一次）。没等到欢迎页就失败并报清楚（说明安装行为变了）。
- **测试页的选择**：不再依赖「第一个 attach 的 page」。关掉欢迎页后用 `Target.getTargets` 选出 `about:blank` 那个 page 作为测试页（按 targetId 排除欢迎页；在 `waitForDebuggerOnStart` 下 attach 时的 `targetInfo.url` 可能还是空或 `about:blank`，不能靠 URL 前缀过滤）。
- **启动期错误不漏进断言**：`launch()` 结尾 `resetLogs()`（`load.e2e`、`ui.e2e` 在用例里 launch 后直接 `assertNoErrors`，关欢迎页时它在途的 CDP 命令可能先失败后收到 detached）。
- `launch()` 新增选项 `keepWelcome?: boolean`（默认 false）：为 true 时不关欢迎页；此时有两个标签页，测试页的 `tabId` 取非欢迎页的那个；harness 开好拦截后先对欢迎页 `Page.reload`，再交给用例断言（首个示例请求发生在拦截之前，不重载就会走「失败 → 重试」的不稳定路径）。
- `palette.e2e.test.ts:178-182` 的「options.html 标签数为 0」断言：harness 关掉欢迎页后它仍成立；在注释里写明依赖 harness 的关闭行为。
- 新增 `tests/e2e/welcome.e2e.test.ts`（Google 模拟服务）：
  1. 启动后出现欢迎页（`keepWelcome`，拦截就绪后重载过），示例卡片里出现模拟译文；请求记在 `google.samples`，`google.count` 仍为 0（锁住「示例请求不计入」）；
  2. 改目标语言为日本語：配置写入，示例重新翻译，`google.samples` 最后一次的目标语言为 `ja`，卡片显示的是 `ja` 那次的译文；
  3. 快捷键行显示 Chrome 报告的 `translate-page` 当前键；
  4. 「开始使用」关闭欢迎页；
  5. 「更多设置」切到通用页、侧栏出现。
- 「更新不打开」：用现有的 `reloadExtension()`（官方文档写明重载未打包扩展按 `update` 处理）验证重载后不再出现欢迎页。

### 5. 跨平台与清单
- manifest 不改：`tabs.create`、`action.getUserSettings` 都不需要新权限；`check-build` 仍应通过（`check-build.mjs:15` 已断言 `permissions` 的精确集合，不再另加断言）。
- 快捷键显示依赖 Chrome 按平台返回的字符串，本机只能看 macOS；CI（Linux）e2e 第 3 条按「与 `commands.getAll()` 返回值一致」断言（写规则，不写死 `Alt+A`），在两个平台都成立。
- 实验只在 macOS 做过；「Linux 上首次加载 reason 也是 install」以 CI 第一次运行为准（若不是，harness 等不到欢迎页会失败并报清楚）。

### 6. 新增文案（需你确认；简体、繁体、英文三语同步）
| key（`options.welcome.*`） | 简体 | 繁体 | English |
|---|---|---|---|
| `title`（页面标题） | 欢迎使用译屿 | 歡迎使用譯嶼 | Welcome to Islet Translate |
| `headline` | 读懂任何网页，保留原文。 | 讀懂任何網頁，保留原文。 | Read any page, keep the original. |
| `target` | 翻译成 | 翻譯成 | Translate into |
| `sampleLabel` | 示例 | 示例 | Example |
| `translating` | 正在翻译示例… | 正在翻譯示例… | Translating the example… |
| `retry` | 重试 | 重試 | Retry |
| `tipPage` | 翻译整页 | 翻譯整頁 | Translate the page |
| `tipSelection` | 翻译选中的文字（或点选中后出现的小圆点） | 翻譯選取的文字（或點選取後出現的小圓點） | Translate selected text (or click the dot that appears) |
| `tipPalette` | 打开指令台 | 開啟指令台 | Open the command palette |
| `noShortcut` | 未设置 | 未設定 | Not set |
| `setShortcut` | 去设置快捷键 | 前往設定快速鍵 | Set shortcuts |
| `pin` | 点浏览器右上角的拼图图标，把译屿固定到工具栏，随时一键翻译。 | 點瀏覽器右上角的拼圖圖示，把譯嶼釘選到工具列，隨時一鍵翻譯。 | Click the puzzle icon at the top right and pin Islet Translate to the toolbar for one-click translation. |
| `start` | 开始使用 | 開始使用 | Get started |
| `more` | 更多设置 | 更多設定 | More settings |

示例原文（英文、中文各一段）是示例数据，不进 locales。

### 7. 改动清单（超过 8 个文件，已知悉）
| 文件 | 要点 |
|---|---|
| `src/entrypoints/background.ts` | install 时打开 `?welcome` |
| `src/lib/messaging/protocol.ts`、`src/lib/translate/admin.ts` | `ProviderTestDraft.sample?` 与校验 |
| `src/entrypoints/options/App.tsx` | 独立的 `welcome` 标志、hooks 之后提前渲染、离开时恢复标题 |
| `src/entrypoints/options/Welcome.tsx`、`welcome.module.css`、`welcome-sample.ts`（新） | 欢迎页 |
| `src/locales/{en,zh_CN,zh_TW}.yml` | 第 6 节 |
| `tests/e2e/harness.ts`、`tests/e2e/welcome.e2e.test.ts`（新）、`tests/e2e/palette.e2e.test.ts`（注释） | 第 4 节 |
| 单测 | 见「测试」 |
| 文档 | CHANGELOG、HANDOFF、README 中英（安装后会看到欢迎页）、known-issues |

## 与既有约定的偏差
| 原文 | 本稿 | 理由 |
|---|---|---|
| 规范 3.9：「在任意网页按 `⌥A`，或点击右侧的悬浮球」 | 三条提示读 Chrome 当前分配的真实快捷键；不提悬浮球 | 快捷键已改为 `⌃⇧A`/`Alt+A`；灵岛不常驻（HANDOFF 第 1、3 节） |
| 规范 3.9：首次访问外文页时悬浮球旁的一次性气泡 | 不做 | 需要常驻层监听，content 只剩约 0.2 KB；总方案 F 也只定了欢迎页 |
| 规范 3.9：欢迎页上点选译文样式 | 不做 | 总方案 F 未列；样式在设置页「通用」可改，欢迎页保持一个必选动作 |
| 规范 3.9：「开始使用」若安装由某网页触发则回到那个页面 | 只关闭欢迎页 | 安装来源页（应用商店）本来就还开着，关掉欢迎页就回到它 |
| 规范 4.1：失败时自动重试 1 次，「显示网络不可用，稍后自动重试」 | 不自动重试，失败显示原因 +「重试」按钮 | 单次请求最长约 30 秒才到期，自动重试会让失败最坏约 60 秒才出现；原因复用后台现成文案 |
| 总方案 F：「经后台翻译，默认 Google」 | 示例**固定**用 Google，不跟随用户改过的默认引擎 | `provider.test` 只看 draft；用 AI 引擎会遇到缺密钥、未授权、花付费额度 |

## 需要你确认的事
1. **固定到工具栏提示**（规范 3.9 有，总方案 F 的「三条提示」里没有）：建议做，未固定时才显示一行，已固定即时消失。
2. **欢迎页只在首次安装打开**、不加「已引导」持久标志：重装会再看一次。
3. 第 6 节文案。

## 不做
- 首次访问外文页的一次性气泡、欢迎页上的样式点选、多步向导、AI 服务配置入口。
- 更新后的「更新说明」页。
- 记录用户是否看过欢迎页、任何统计。

## 测试
**单测**
- `admin`（`provider.test`）：`sample` 非字符串、空串、超过 300 字符被拒；带 `sample` 时请求文本为它；不带时仍是 `Hello, world.`（锁住现有「测试连接」）。
- `App`：`?welcome` 渲染欢迎页且无侧栏、暗色生效；不带查询串重新加载（`#general`）是普通设置页且标题恢复；其他地址（含 `#welcome`、`?welcome=1`）不显示欢迎页（`page-hash.test.ts` 不改）。
- `Welcome`（happy-dom + `createRoot`，同 `engine-item.test.ts` 的写法）：初始目标语言来自配置；改语言先 `patch`，写入存储、配置里的目标语言变了才重译，`patch` 失败不重译并提示；请求 draft 恒为 `{ engine: 'google', baseURL: '', model: '' }`（即使配置的默认引擎是 DeepSeek）；目标为 `en` 时示例原文为中文段；**旧请求晚到不覆盖新结果**；失败不自动重试，显示原因与「重试」，请求中「重试」禁用；快捷键为空显示「未设置」与链接；`isOnToolbar` 为 true 不显示提示、为 false 显示、`onUserSettingsChanged` 后消失、卸载时移除监听、接口抛错不显示；「开始使用」调用 `tabs.remove`；「更多设置」调用 `location.replace('options.html#general')`。
- background 的 install 监听在 `defineBackground` 闭包里，没有单测先例，不为它抽函数；由 e2e 的「启动出现欢迎页」与「重载不再打开」覆盖。

**e2e**：见第 4 节，5 条新用例 +「欢迎页开着时 `openOptionsPage()` 另开设置页」1 条 +「重载不再打开」1 条，共 7 条；现有 107 条在 harness 修改后全部照常通过，其中 `google.count` 为 0 的 8 处断言（llm、glossary、retry-cache、input、palette、polish）连跑两次不偶发失败。

`npm run check` 与 `npm run build && npm run test:e2e` 全部通过；CI（Linux）通过后再报完成。

## 真机验收（生产构建，`npm run build` 后在干净的 Chrome 配置里加载）
1. 加载扩展后自动打开欢迎页，30 秒内看到示例译文（计时：从页面出现到译文出现）。
2. 改目标语言，示例重新翻译；打开设置页「通用」，目标语言已同步。
3. 三条快捷键与 `chrome://extensions/shortcuts` 一致；在那里清空一个后刷新欢迎页，显示「未设置」。
4. 未固定时有提示；固定后提示消失。
5. 点「重新加载」扩展：不再打开欢迎页。
6. 欢迎页还开着时，从弹出面板或指令台点「打开设置」：应另开一个设置页、欢迎页保留（headless 实验与 e2e 已确认，真机再看一眼）。
7. 窄窗口（< 480px）与暗色下排版正常；日文目标语言的译文按日文字形显示。
8. 按 UI 规范 4.1 找人试用（可由你安排，或以你自测为准）。

## 最脆弱的假设
本方案假设**新安装用户的默认引擎 Google 免费端点可用**，示例才能「零配置」译出来。如果 Google 端点在用户网络下不可达（例如部分地区），欢迎页的第一次翻译就会失败。设计已为此变形：失败时显示后台给的原因与「重试」，页面其余部分（目标语言、快捷键、固定提示、开始使用）照常可用，不会卡住；同时这正是用户需要知道的信息（默认引擎在他的网络下不可用）。30 秒验收只在 Google 可达的网络下有意义。

第二个假设：**Linux 上 `--load-extension` 首次加载的 reason 也是 `install`**。macOS 已实测；Linux 以 CI 为准，若不是，harness 等不到欢迎页会明确报错，届时改为「等到就关、等不到就继续」。

## 已知限制（写进 known-issues）
- 默认 Google 端点不可达时，欢迎页示例翻译失败，只能重试或去设置换引擎。
- 卸载后重装会再看到欢迎页。
- 快捷键按 Chrome 返回的字符串原样显示，不做本地化格式化。
- 企业策略安装、同步安装同样会触发 install，也会打开欢迎页。
- 示例翻译固定用 Google，与用户之后选的默认引擎无关。

## 附录 A：FluentRead 调研（`400bfddcc`）
- 没有安装后欢迎页；`onInstalled` 只用于恢复素材导入闹钟，不区分 install/update，安装和更新都不开标签页。
- 引导在弹出面板里：以 `uiLanguageSetupCompleted` 标志判断，第一步确认界面语言，第二步可选场景预设；没有目标语言、示例翻译、快捷键提示、固定到工具栏提示。
- e2e（Playwright 脚本）通过预写配置跳过引导。
- 借鉴：默认选中浏览器界面语言；保存失败就地提示可重试。不照搬：引导放在弹出面板（没有主动触达）、为竞态做的重型机制。

## 附录 B：本仓库接入点
- `background.ts:158-179`：`rebuildMenus` 挂在 `onInstalled`、`onStartup`；`:208` 另一个 `onInstalled` 用于加载配置。两者都不看 `details`。
- `options/App.tsx:14-34`：`Page` 联合与 `pageFromHash`、`PAGES` 表驱动侧栏；外壳固定为侧栏 + 主区。
- `GeneralPage.tsx:165-201`：目标语言下拉用 `patch([{ path: 'language.target', value }])`；默认目标语言 `defaultTargetLanguage(uiLanguage)`（`defaults.ts:9`、`languages.ts:49`）。
- `options/hooks.ts:19-20`：`provider.test` 消息，`ProviderTestDraft { engine, baseURL, model, apiKey?, thinking?, extraBody? }`，返回 `{ latencyMs, text }`；样本写死 `TEST_SAMPLE = 'Hello, world.'`（`admin.ts:24`）；目标语言取后台配置（`admin.ts:130,140`）；`provider.test` 只看 draft 里的 engine、baseURL、model、thinking、extraBody，不读配置里的引擎（`admin.ts:108-123`）；发送方守卫 `isOptionsSender` 放行 `options.html#…`（`admin.ts:55-62`）；不写缓存、独立冷却键。
- 快捷键：弹出面板 `useShortcut()` 直接 `browser.commands.getAll()`；未分配文案 `popup.noShortcut`、按钮打开 `chrome://extensions/shortcuts`。
- e2e：`harness.ts:632-636` 断言启动时只有一个标签页；`:532` 第一个 attach 的 page 当作测试页；`waitForExtPage` 精确匹配 URL；`palette.e2e.test.ts:178-182` 断言没有 options.html 标签页。

## 附录 C：官方文档与本机实验（2026-11-30）
- `chrome.action.getUserSettings()`：Chrome 91+，`isOnToolbar` 表示用户是否把扩展固定到工具栏；文档未列权限要求；`action.onUserSettingsChanged` 为 Chrome 130+（https://developer.chrome.com/docs/extensions/reference/api/action）。
- `chrome.tabs`：「Most features don't require any permissions to use. For example: creating a new tab…」；`tabs` 权限只影响 `url`、`pendingUrl`、`title`、`favIconUrl` 字段（https://developer.chrome.com/docs/extensions/reference/api/tabs）。`getCurrent`、`remove` 文档无专门权限说明，按「多数功能无需权限」推断，**未单独验证**，实现时以单测之外的 e2e 第 4 条（开始使用关闭页面）为准。
- `runtime.onInstalled`：reason 取值 install、update、chrome_update、shared_module_update；重载未打包扩展按 `update` 触发（https://developer.chrome.com/docs/extensions/reference/api/runtime）。文档**没有**说明首次 `--load-extension` 的 reason。
- 本机实验（macOS，Chrome for Testing，参数同 e2e）：最小扩展在 `onInstalled` 里 `tabs.create('about:blank#reason=' + reason)`，全新配置首次加载后出现 `about:blank#reason=install`，确认首次加载为 `install`。

## 审查记录（第 1 稿，Opus 对抗式审查，2026-11-30）
| 发现 | 处理 |
|---|---|
| 「更多设置」离不开欢迎页：`pageFromHash` 对欢迎页的 hash 与 `#general` 都返回 `'general'`，`setPage` 值不变不重渲染；提前返回若在 hooks 之前，`useTheme` 失效 | 采纳：独立 `welcome` 标志，提前返回放在所有 hooks 之后，离开时恢复标题，`location.replace`（实现时改为查询串 `?welcome` 与整页重新加载，见偏差第 10 条） |
| 示例 draft 没写清；取配置引擎会遇到缺密钥、`permission-missing`、花付费额度 | 采纳：固定 `{ engine: 'google' }`，单测锁住，列入偏差表 |
| 旧语言请求可能晚于新请求返回，把卡片盖回旧语言 | 采纳：递增序号只采用最新结果，补单测 |
| e2e 竞态：示例请求在拦截前发出、重试被模拟服务计数（8 处 `count` 为 0 的断言会偶发失败）；启动期错误漏进 `assertNoErrors`；标签数只查一次；按 URL 前缀选测试页不可靠；`keepWelcome` 时 `tabId` 与首个请求不稳定 | 采纳：示例原文从 `welcome-sample.ts` 导入并排除计数（另记 `samples`）；`launch()` 结尾 `resetLogs`；`waitFor` 等到只剩 1 个标签；关闭后用 `Target.getTargets` 按 targetId 选测试页；`keepWelcome` 时取非欢迎页的 tabId 并在拦截就绪后重载欢迎页 |
| background 单测写不出来（`defineBackground` 闭包，无先例） | 采纳：去掉该单测，由 e2e 覆盖 install 与 update |
| 建议：`check-build` 已断言权限精确集合，不必再加；不自动重试、请求中禁用重试；欢迎页开着时「打开设置」的行为；读屏、`lang`、窄窗口、暗色；`onUserSettingsChanged` 卸载移除与类型；企业或同步安装；行号 | 全部采纳（「打开设置」的行为列为真机验收第 6 条，未验证） |

## 实施记录（2026-11-30）

分支 `feat/m4f-onboarding`，基于 main `dd8fd94`。

### 范围
按第 1–6 节实现，manifest 未改。与第 7 节改动清单的出入：`GeneralPage.tsx` 导出 `TARGET_OPTIONS` 给欢迎页复用；`vitest.e2e.config.ts` 只改了一行注释（`launch()` 最坏等待时间）。

### 要点
- **打开时机**：`background.ts` 在 `rebuildMenus` 之后新增一个 `onInstalled` 监听，`reason === 'install'` 才 `tabs.create(options.html?welcome)`（失败静默）。
- **App**：独立的 `welcome` 标志（`location.search === '?welcome'`，加载时定下，`hashchange` 只更新侧栏页面），在所有 hooks 之后提前返回 `<Welcome />`；`document.title` 由一个随 `welcome` 的 effect 设置（欢迎页用 `options.welcome.title`，其余为 `options.title`）。`pageFromHash`、`Page`、`PAGES` 未改。
- **示例**：`useSample()` 每次请求递增序号，回来时不是最新就丢弃（卸载时也作废）；`admin.test({ ...SAMPLE_DRAFT, sample })`，`SAMPLE_DRAFT = { engine: 'google', baseURL: '', model: '' }`。示例跟随配置里已保存的目标语言：就绪时发第一次，之后目标语言每变一次（写入存储才会变）就重译一次，所以保存失败不重译、几次保存的回复谁先谁后都以存储为准；`patch` 失败在目标语言卡片里显示 `describeError(…, errors.config.writeFailed)`（`role="alert"`）；保存也按序号只认最后一次，成功时清掉旧的保存错误。示例失败显示 `describeError(…, errors.action.connectFailed)` +「重试」，不自动重试。原文 `lang` 为示例自己的语言，译文 `lang` 为目标语言；译文区 `aria-live="polite"`，失败信息 `role="alert"` 放在它旁边，不嵌套。
- **后台**：`ProviderTestDraft.sample?`，`parseDraft` 校验字符串、非空、≤ `TEST_SAMPLE_MAX`（300），否则 `invalid-payload`；段落文本为 `draft.sample ?? TEST_SAMPLE`，其余（不写缓存、独立冷却键、时限）不变。
- **快捷键与固定提示**：`commands.getAll()` 原样显示在一个键帽里；空串或缺失时显示文字按钮「未设置 · 去设置快捷键」，点后 `tabs.create('chrome://extensions/shortcuts')`；加载中或 `getAll` 失败时三行右侧什么都不显示（不给假的「未设置」）。`action.getUserSettings()` 的 `isOnToolbar === false` 才显示提示，`onUserSettingsChanged` 即时更新，卸载时 `removeListener`；`action` 不存在、调用同步抛错或拒绝时不显示，卸载也不报错。
- **离开**：「开始使用」`tabs.getCurrent()` → `tabs.remove(id)`，拿不到或出错时 `window.close()`；「更多设置」`location.replace('options.html#general')`（整页重新加载，去掉查询串）。
- **e2e harness**：按第 4 节落地：示例原文从 `welcome-sample.ts` 导入，Google 模拟服务逐个 `q` 判断，示例文本记进 `google.samples`（`{ text, target }`），用 `mockSample(text, target)`（`[目标语言] ` + `mockTranslate`）应答、不走用例的 handler，不计入 `count`、`texts`、`targets`；启动时等欢迎页（5 秒；等不到时报错并列出当时所有 page target 的 URL，指出可能是本平台首次加载的 reason 不是 `install`），默认把它的 targetId 记进 `closing` 集合再关掉，`waitFor` 到 `tabs.query` 只剩 1 个、再等它的会话 detach；`closing` 里的 target 的 CDP 失败与日志不记成错误。用 `Target.getTargets` 选 `about:blank` 那页作测试页并补 `Page.enable`。`launch()` 结尾只清 `google.samples`，不清错误：worker 与测试页的启动期错误照样让 `assertNoErrors` 失败。`keepWelcome` 时测试页 `tabId` 取欢迎页 `tabs.getCurrent()` 之外的那个，清掉 samples 后重载欢迎页；失败时 `saveArtifacts` 另截 `welcome.png`。新增 `pageUrls()`（所有 page target 的 URL）。`palette.e2e.test.ts` 的「options.html 标签数为 0」加了依赖说明。

### 「未验证」项的结果
- `tabs.getCurrent` / `tabs.remove` 无需 `tabs` 权限：e2e「Get started」用例先把 `window.close` 换成空函数，标签仍被关掉，说明走的是 `tabs.remove`；harness 的 `keepWelcome` 也用 `tabs.getCurrent()` 取标签 id。已验证（headless Chrome for Testing，macOS）。
- `onUserSettingsChanged` 的类型：`wxt/browser` 已有，未补声明，`tsc` 通过；事件在真机上是否即时触发仍以真机验收第 4 条为准。
- 欢迎页开着时 `runtime.openOptionsPage()`：第 1 版用 `#welcome` 时，一次性实验里 Chrome 没有新开标签，复用了欢迎页那一页（「打开设置」会回到欢迎页）；主会话用最小扩展复核同一结论，并确认改成 `?welcome` 后会另开一个干净的 `options.html`、欢迎页保留。已改为查询串（偏差第 10 条），e2e 新增一条锁住。同一实验里 headless 的 `getUserSettings()` 返回 `isOnToolbar: false`。

### 测试增量
- 单元 +29（2861 → 2890，109 → 111 个文件）：`admin.test.ts` +3（带 `sample` 时请求文本为它、不带时仍是 `Hello, world.`、非字符串 / 空串 / 超长被拒且上限锁为 300）；`welcome.test.ts` 23（新）；`app-welcome.test.ts` 3（新，`page-hash.test.ts` 未改）。
- e2e +7（107 → 114，跳过 2 不变）：`tests/e2e/welcome.e2e.test.ts` 第 4 节 5 条 +「欢迎页开着时 `openOptionsPage()` 另开设置页」+「重载不再打开」。
- 反向验证：每条新测试都临时改坏对应代码，确认失败后恢复。单测 41 处（admin 5、欢迎页 29、App 7），e2e 10 处（更新也打开、harness 不排除示例、不调 `tabs.remove`、用 `location.hash` 赋值、改写快捷键、改语言后不重译、「更多设置」保留查询串、欢迎页用 `#welcome` 时 `openOptionsPage()` 不另开、重载后打开欢迎页被轮询抓到、worker 启动期抛异常），全部先失败再恢复。worker 启动期异常：新 harness 下 `load.e2e` 3 条失败；同一异常配旧的结尾 `resetLogs()` 时 3 条全部通过，即旧写法会吞掉它。`closing` 静音去掉后现有用例仍通过（关页时实际没有报错，它是防护）；worker 里的 `console.error` 本来就只进 sw.log、不算错误，与本批无关。harness 不排除示例时，用例 1 首轮 `count` 为 1、重试为 2，说明拦截前发出的示例确实会在重试时被模拟服务接到。
- 全量 e2e：check 第 1 轮修正后在最终代码上连跑两次，都是 114 通过 2 跳过、没有任何重试。修正前的两次是 113 通过 2 跳过，其中一次有 1 条用例重试后通过（`palette.e2e.test.ts` 的「停靠位置变化时指令台跟随灵岛」，几何断言 732 > 3，与 Google 计数无关；之后单独连跑该文件 4 次没有重试）。8 处 `google.count` 为 0 的断言都没有失败过。

### 体积实测（gzip）
- background：66.19 → 66.24 / 67 KB（+0.05，方案估 0.15），余约 0.76。
- options：102.77 → 104.44 / 150 KB（+1.67，方案估 2–3）。其余包不变。

### 与方案的偏差
1. **快捷键用一个键帽**：原型把 `⌃⇧A` 拆成三个键帽；第 2 节要求原样显示、不自己格式化（Windows / Linux 的 `Alt+Shift+S` 拆开就是格式化），所以整串放进一个键帽，样式按原型。
2. **「未设置 · 去设置快捷键」是一个文字按钮**：照原型的样子，用两个已有键 `noShortcut`、`setShortcut` 加 ` · ` 拼成；没有新增文案。
3. **「请求进行中时重试禁用」做成换成加载状态**：点「重试」后卡片换成原型的「正在翻译示例…」状态，重试按钮不再显示，所以请求中按不到；没有显示一个禁用的按钮。
4. **加载进度条贴在卡片底边**（绝对定位），原型放在文字下方的流里；这样加载、成功、失败三种状态的卡片高度不跳。
5. **保存失败与配置读取失败的提示**：方案只写「提示」，实现为就地一行 `role="alert"`，用已有的 `errors.config.writeFailed`、`errors.config.readFailed` 兜底；配置没就绪时不显示目标语言卡片与示例卡片。
6. **示例请求不走用例的 Google handler**：第 4 节只写了不计数；示例也不交给 `mockGoogle` 的 handler（避免慢速、失败的模拟影响它），改由 `mockSample` 按目标语言给出不同的译文，用例 2 才能分辨卡片显示的是 `ja` 那次。
7. **harness 用 `closing` 集合静音被关的欢迎页，而不是在 `launch()` 结尾整体 `resetLogs()`**（第 4 节原写法会把 worker 与测试页的启动期错误一起清掉，check 第 1 轮指出）；关掉后再等它的会话 detach（2 秒）。几个新等待用短超时，让 `launch()` 的最坏等待仍低于 60 秒的 hook 超时。
8. **英文示例沿用原型那句**；中文示例（目标语言为英文时用）是新写的一句，带 `i18n-ignore: sample text`。
9. **品牌位文字用 `manifest.name`**：中文界面是「译屿」，英文界面是「Islet Translate」。
10. **欢迎页地址用查询串 `options.html?welcome`，不用 `#welcome`**（总方案与第 1、2 节原写 hash）：`runtime.openOptionsPage()` 会复用已开着的 `options.html` 标签而不管 hash，欢迎页开着时从弹出面板或指令台点「打开设置」就会回到欢迎页（本批第一次实现时的一次性实验发现；主会话在 Chrome for Testing、与 e2e 同参数的最小扩展上复核：`tabs.create(options.html#welcome)` 后 `openOptionsPage()` 只有一个 options 标签；改成 `?welcome` 后另开一个干净的 `options.html`，欢迎页保留）。相应地：`App` 认 `location.search === '?welcome'`；「更多设置」改为 `location.replace('options.html#general')`，整页重新加载、去掉查询串，之后 `openOptionsPage` 能复用这个标签；harness 与用例按 `?welcome` 找页面；e2e 新增「欢迎页开着时 `openOptionsPage()` 另开设置页、欢迎页仍在」。真机验收第 6 条的预期随之改为「另开设置页」。
11. **check 第 1 轮的其他修正**：示例失败的 `role="alert"` 移出 `aria-live` 区；保存按序号只认最后一次，成功时清掉旧错误；`commands.getAll` 失败时不显示假的「未设置」；`useOnToolbar` 对缺失的 `action` 与同步抛错做了防护；「重载不再打开」由固定等 1.5 秒改为 1.5 秒内持续轮询 `pageUrls()`，一出现 `?welcome` 就失败（否定断言只能取一个时间窗，更晚出现的漏掉，已在注释写明）；欢迎页用例 2 的样本断言改为 `toContainEqual`（重载前请求的迟到重试可能排在最后）。

### 实现审查（check，第 2 轮，2026-11-30）
第 2 轮没有 high / medium，以下小修都已完成：
1. **（low）连续改两次目标语言，前一次写入成功但回复晚到、后一次失败时，示例卡片停在改动前的语言**：改为示例始终跟随配置里已保存的目标语言（`useEffect` 依赖 `target`，每次变化都重译），保存的回复只决定错误提示（按序号只认最后一次）。这是改动最小的一种：成功回复不再自己触发重译，重译一律等存储变化。副作用是在别的标签改了目标语言，欢迎页示例也会跟着重译（第 1 轮记为可接受的「不重译」，现在反而一致了）。补单测：上述场景卡片最终是配置里的语言。
2. **（advisory）**：补单测「早的保存晚到且成功：不重译、不清掉最后一次的错误、卡片不动」；把守卫改成 `current !== saving.current && !result.ok` 时该用例失败。
3. `useOnToolbar` 卸载时 `removeListener` 抛错：补单测，去掉 try/catch 时失败。
4. `app-welcome.test.ts` 的「只改 hash 仍停在欢迎页」：现实现下 `welcome` 只在加载时定下，这条拦不住有意义的回归，删除；`#welcome` 的回归由「其他地址不显示欢迎页」拦住。
5. `palette.e2e.test.ts` 的说明改为：`tabs.query` 连查询串一起匹配，这个模式本来就匹配不到 `options.html?welcome`（不依赖 harness 关掉欢迎页）。
6. 文档：本节；第 2 节测试、「e2e 共 7 条」与「更多设置」写法；测试数字同步（单测 2890）。

反向验证：用第 1 轮的写法（成功回复后直接 `run(value)`、示例只在首次就绪时翻译）跑新单测，第 1 条场景与「写入存储后才重译」失败；守卫改为只拦失败、去掉卸载 try/catch 各自让对应用例失败；恢复后全部通过。

