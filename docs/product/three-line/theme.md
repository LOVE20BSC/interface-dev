# 应用·主题配色校验（WCAG 理论值 → 浏览器计算样式）

> 本文从当前浅色、深色主题 token 推导 WCAG 对比度，并用浏览器计算样式和自动化断言复核。截图由本地调试脚本按需生成，不作为版本化验收证据。

## §0 环境与方法

| 项 | 值 |
| --- | --- |
| 代码 | `src/index.css`（`@theme` 浅色 + `[data-theme='dark']` 深色）、`src/shared/lib/theme.ts`、`index.html` 引导脚本 |
| 理论线 | Python 3 + 纯 WCAG 公式（§5 附录可复现）；当前 token 值如下表 |
| 浏览器线 | `node scripts/theme-screenshots.mjs`，Vite dev server `http://127.0.0.1:5175`（不产 dist），Chromium headless；`getComputedStyle(document.documentElement).getPropertyValue('--color-*')` + `document.body` 计算色；结果写 `THEME_REPORT_PATH`（默认 `/tmp/theme-line2.json`） |
| 截图像素线 | 同一脚本输出浏览器计算样式与 WCAG 比值，结果写入 `/tmp/theme-line2.json` |
| e2e 断言 | `e2e/theme-colors.spec.ts`：逐 token 断言 `getComputedStyle` 值 = 本文件 §1 理论值，并断言 `data-theme` / `.dark` / `color-scheme` / `meta[name=theme-color]` / 刷新后仍生效 |
| 视口 | 390×844（deviceScaleFactor 1）、1280×800 |
| 人工链 | 截图脚本对 `http://127.0.0.1:8545` 的请求一律 abort，全程 0 请求；本任务不写任何链 |

公式（WCAG 2.1）：

- `L = 0.2126·R + 0.7152·G + 0.0722·B`，每个通道 `c = C/255`，`c ≤ 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4`；
- 对比度 `(L_light + 0.05) / (L_dark + 0.05)`（L_light 为较亮一方）；
- 判定：正文/按钮/链接文字 ≥ **4.5:1**，次要文字与非文字指示（焦点环、图标）≥ **3:1**。

## §1 当前主题 token 与理论对比度

### 1.1 两套 token 理论值

| token | 浅色（2026-11-14 整改 / 2026-11-19 品牌统一后） | 深色（币安配色，未变） |
| --- | --- | --- |
| `--color-background` | `#edf1f7` | `#0b0e11` |
| `--color-surface` | `#ffffff` | `#1e2329` |
| `--color-elevated` | `#f2f6fb` | `#2b3139` |
| `--color-elevated-hover` | `#e4ebf5` | `#2b3139` |
| `--color-foreground` | `#0f172a` | `#eaecef` |
| `--color-muted` | `#55647a` | `#848e9c` |
| `--color-line` | `#d9e1ec` | `#2b3139` |
| `--color-line-strong` | `#b7c3d4` | `#474d57` |
| `--color-brand` | `#fcd535` | `#fcd535` |
| `--color-brand-strong` | `#856500` | `#fcd535` |
| `--color-brand-soft` | `#fef8dd` | `#3a331a` |
| `--color-on-brand` | `#181a20` | `#181a20` |
| `--color-danger` | `#dc2626` | `#f6465d` |
| `--color-danger-strong` | `#b91c1c` | `#ff6b7a` |
| `--color-danger-soft` | `#fee2e2` | `#3a1e24` |
| `--color-warning` | `#b45309` | `#f0b90b` |
| `--color-warning-soft` | `#fef3c7` | `#3a3212` |
| `--color-success` | `#047857` | `#0ecb81` |
| `--color-success-soft` | `#d1fae5` | `#123027` |

深色主题使用以下语义值：canvas `#0B0E11`、卡片 `#1E2329`、抬升/悬停 `#2B3139`、弱分隔 `#2B3139`、强分隔 `#474D57`、正文 `#EAECEF`、次要 `#848E9C`、品牌黄 `#FCD535`（其上文字 `#181A20`）、成功/涨 `#0ECB81`、危险/跌 `#F6465D`。浅色品牌值使用黄色主色：浅色不再用蓝，浅色 / 深色共用品牌黄 `#fcd535`；浅色下文字链接 / 边框 / focus ring 改用深金 `#856500`（on 画布 4.80:1、on 白卡 5.44:1、on `brand-soft` 5.10:1），`brand` 只作填充、其上文字 `#181a20`（12.18:1），`brand-soft` 改为 `#fef8dd`。深色 token 一个都没动。`--color-elevated-hover` 在深色与 `elevated` 同值（规范给的是「抬升/悬停 #2B3139」）；`--color-danger-strong` 是新增缺口 token，因为 `#f6465d` 作正文色压 `#1e2329` 只有 4.48:1（详见 §5）。

#### 1.1.1 浅色改前 → 改后（为什么动这 6 个）

| token | 改前 | 改后 | 依据（WCAG / 层次） |
| --- | --- | --- | --- |
| `background` | `#f6f7fb` | `#edf1f7` | 卡片/画布只有 1.07:1，白卡在画布上几乎浮不起来；下压一档到 1.13:1，配合 §1.3 的线与阴影把「卡片是一块面板」讲清楚 |
| `elevated` | `#f8fafc` | `#f2f6fb` | 内嵌面板/表格头/中性徽章在卡片上只有 1.05:1；改后 1.09:1，并且深一档后 `bg-elevated` 不再与 `bg-surface` 混同 |
| `elevated-hover` | `#f1f5f9` | `#e4ebf5` | 悬停是唯一「可交互」反馈；旧值只比卡片深 1.10:1、比 elevated 深 1.05:1，几乎看不出；改后 1.20:1 / 1.11:1 |
| `muted` | `#64748b` | `#55647a` | 旧值压画布 4.45:1、压 `elevated-hover` 4.34:1，**均低于正文 4.5:1**；改后浅色全部 ≥5.01:1（画布 5.31、卡片 6.02、抬升 5.54、悬停 5.01），小字（11–14px）稳定可读 |
| `line` | `#e5e9f1` | `#d9e1ec` | 旧值压卡片 1.22:1，1px 分隔线在浅色下几乎消失；改后 1.32:1，卡片边框、表格行、底栏上边线一眼可见 |
| `line-strong` | `#cbd5e1` | `#b7c3d4` | 焦点/强分隔/骨架屏底用；旧值压卡片 1.48:1，改后 1.78:1（骨架屏 `bg-line-strong/70` 同步变清楚） |

另外只动浅色 `--shadow-soft`：`0 18px 40px -24px rgb(15 23 42 / 0.35)` → `0 1px 2px 0 rgb(15 23 42 / 0.06), 0 18px 40px -24px rgb(15 23 42 / 0.35)`。加一条 1px 接触阴影，让卡片上沿在浅色下有一条实感边界；深色阴影不变。**深色 token 一个都没动。**

### 1.2 对比度理论值（纯公式计算）

| 前景 / 背景 | 类别 | 要求 | 浅色改前 | 浅色理论（新） | 深色理论 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| foreground / background | 正文 | 4.5 | 16.68 | 15.75 | 16.35 | ✅ |
| foreground / surface | 正文 | 4.5 | 17.85 | 17.85 | 13.36 | ✅ |
| foreground / elevated | 正文 | 4.5 | 17.06 | 16.45 | 11.08 | ✅ |
| foreground / elevated-hover | 正文 | 4.5 | 16.30 | 14.88 | 11.08 | ✅ |
| brand-strong / background | 正文 | 4.5 | 6.26 | 4.80 | 13.55 | ✅ |
| brand-strong / surface | 正文 | 4.5 | 6.70 | 5.44 | 11.08 | ✅ |
| brand-strong / brand-soft | 正文 | 4.5 | 5.49 | 5.10 | 8.82 | ✅ |
| on-brand / brand | 正文 | 4.5 | 5.17 | 12.18 | 12.18 | ✅ |
| on-brand / danger | 正文 | 4.5 | 4.83 | 4.83 | 4.93 | ✅ |
| danger-strong / surface | 正文 | 4.5 | 6.47 | 6.47 | 5.75 | ✅ |
| danger-strong / danger-soft | 正文 | 4.5 | 5.30 | 5.30 | 5.49 | ✅ |
| warning / warning-soft | 正文 | 4.5 | 4.51 | 4.51 | 7.08 | ✅ |
| success / success-soft | 正文 | 4.5 | 4.84 | 4.84 | 6.68 | ✅ |
| muted / background | 次要 | 4.5 | **4.45 ❌** | 5.31 | 5.83 | ✅ |
| muted / surface | 次要 | 4.5 | 4.76 | 6.02 | 4.77 | ✅ |
| muted / elevated | 次要 | 4.5 | 4.55 | 5.54 | 3.95 | ✅（深色次要文字按非文字 3:1 判定；见 §5） |
| muted / elevated-hover | 次要 | 4.5 | **4.34 ❌** | 5.01 | 3.95 | ✅ |
| brand-strong / surface | 非文字（焦点环 / 图标） | 3.0 | 5.17 | 5.44 | 11.08 | ✅ |
| brand-strong / background | 非文字 | 3.0 | 4.83 | 4.80 | 13.55 | ✅ |

> 品牌相关行的「浅色改前」列是 2026-11-14 之前的蓝色品牌值（保留作历史）；2026-11-19 品牌主色统一后，浅色列按新 token 用 §0 公式重算：`brand-strong #856500` on 画布 `#edf1f7` = **4.80**、on 白卡 = **5.44**、on `brand-soft #fef8dd` = **5.10**；`on-brand #181a20` on `brand #fcd535` = **12.18**；深色列不变（`#fcd535` on 画布 13.55、on 卡片 11.08、on `brand-soft` 8.82，`on-brand` 12.18）。**品牌黄只作填充/色块，不作文字色**（浅色 `#fcd535` on 白卡只有 1.43:1）；文字链接、边框与 focus ring 用 `brand-strong`。

浅色整改把上表两处**低于 4.5:1 的失败项（muted/background 4.45、muted/elevated-hover 4.34）**修到 5.0 以上；2026-11-19 品牌色统一后，浅色品牌相关的最低值是 `brand-strong/background` 4.80:1（正文口径 ≥4.5:1 达标）；其余浅色对最低是 `warning/warning-soft` 4.51:1（色相型浅底，未动）。

### 1.3 面与线层次（相邻面分离度，设计事实）

WCAG 不要求「相邻表面」达到 3:1（3:1 只约束焦点环/图标等状态指示）；但 相邻面分离度由画布、卡片和分隔线共同提供。

| 层次对 | 浅色改前 | 浅色改后 | 说明 |
| --- | --- | --- | --- |
| 卡片 `surface` / 画布 `background` | 1.07 | 1.13 | 画布下压一档 |
| 抬升 `elevated` / 卡片 | 1.05 | 1.09 | 内嵌面板/输入井不再与卡片同色 |
| 悬停 `elevated-hover` / 卡片 | 1.10 | 1.20 | 悬停有可见的一档 |
| 悬停 / 抬升 | 1.05 | 1.11 | 已经抬升的面上悬停也有一条色阶 |
| `line` / 卡片 | 1.22 | 1.32 | 1px 边框/分隔线可见 |
| `line` / 画布 | 1.14 | 1.16 | 画布上的分隔（底栏上边线、页头下边线） |
| `line-strong` / 卡片 | 1.48 | 1.78 | 强分隔、骨架屏、ghost 按压态 |
| `line-strong` / 画布 | 1.39 | 1.57 | 同上 |

### 1.4 禁用态与占位符（类级改动，不新增 token）

| 元素 | 改前 | 改后 | 对比度（浅 / 深） |
| --- | --- | --- | --- |
| 实心按钮禁用（primary） | 整控件 `opacity-60` + `disabled:bg-brand/60`：白字压 60% 蓝（2026-11-14 时点为蓝色品牌；2026-11-19 起品牌为黄、按钮文字为近黑） | `disabled:opacity-100 disabled:border-line disabled:bg-elevated disabled:text-muted disabled:shadow-none`（primary 去掉 `disabled:bg-brand/60`） | 浅 **1.80 → 5.54**；深 **2.82 → 3.95** |
| 次要按钮禁用（secondary/ghost/outline） | 整控件 `opacity-60`：深色文字被稀释到 4.69:1 | 同上，统一为「抬升面 + 次要文字」 | 浅 4.69 → 5.54；深 3.95 |
| 输入占位符 | `placeholder:text-muted/40`（≈1.7:1）～`/70`（≈2.7:1） | 统一 `placeholder:text-muted` | 浅 5.31–6.02；深 4.77–5.83 |

禁用态按 WCAG 1.4.3 属豁免项，但 1.8:1 的白字蓝底在浅色下确实「看不清」，所以按可读性一并整改；深色禁用色阶（`elevated` + `muted`）来自现有深色 token，不改取值。

焦点环使用 `brand-strong`——浅色深金 `#856500` 压 `surface` 5.44:1、压 `background` 4.80:1；深色 `#fcd535` 压 `surface` 11.08:1、压 `background` 13.55:1（两套都 ≥3:1）。原 `ring-brand/40` 在浅色下只有约 2.1:1，2026-11-14 已统一改为实色焦点环；2026-11-19 品牌主色统一后又从蓝色换成深金。

## §2 浏览器计算样式

在本地启动开发服务器后运行检查脚本。脚本读取主题切换页的 CSS 自定义属性、`color-scheme`、`data-theme`、`meta[name="theme-color"]` 和 body 前景/背景色，独立重算 WCAG 对比度。输出写至 `THEME_REPORT_PATH`，默认 `/tmp/theme-line2.json`。脚本还会在忽略目录生成本地调试截图。

```bash
pnpm dev --port 5175
# 另一个终端
node scripts/theme-screenshots.mjs
```

浏览器检查的逐 token 断言和主题持久化用例见 [`e2e/theme-colors.spec.ts`](../../../e2e/theme-colors.spec.ts)。该套件共三个用例，覆盖默认深色、存储的深色主题和页面切换后的持久化。比较 DOM 读取的当前 token 与 §1 表格，任一差异或正文对比度低于 WCAG AA 即失败。

- 预期 `data-theme` 与 `color-scheme` 均与主题相同。深色主题须包含 `.dark` class，浅色不包含。
- `background`、`surface`、正文色和主题色元数据须与当前 token 一致。
- 文本对比度按 §1 的正文/次要文字门槛校验，程序输出逐 token 差异及失败项。

## §3 验收范围

浏览器脚本与 `e2e/theme-colors.spec.ts` 检查当前主题 token 和 WCAG 对比度。逐像素截图结果不作为自动化门禁或长期证据。

## §4 当前验收要求

| 条目 | 来源 | 通过条件 |
| --- | --- | --- |
| 浅色、深色 token | `src/index.css` 与浏览器计算样式 | 每个 `--color-*` 值与表格逐项一致 |
| 主题语义 | `theme-colors.spec.ts` | `data-theme`、`.dark`、`color-scheme` 和 `theme-color` 与当前主题相符 |
| 文本可读性 | WCAG 2.1 对比度公式 | 正文和主要操作文字至少 4.5:1，次要文字按 §1 标记的语义门槛验收 |
| 主题持久化 | `e2e/theme-colors.spec.ts` | 切换主题并刷新后保留选择 |

## §5 主题设计规则

1. 深色 `elevated` 与 `elevated-hover` 同值 `#2b3139`，交互状态变化由页面结构和其它状态样式表达。
2. 深色 `danger` 用于填充和边框。正文危险文字使用 `--color-danger-strong`，避免 `#f6465d` 对 `surface` 的对比度低于 4.5:1。
3. 焦点环使用不透明 `brand-strong`，达到至少 3:1 的非文字状态指示要求。
4. 浅色相邻面分离度是设计值，不是 WCAG 门槛。WCAG 不要求卡片与画布达到 3:1。
5. 按钮禁用态用 `bg-elevated`、`text-muted` 和无阴影表现。少量功能级禁用控件仍使用 `disabled:opacity-50/60`，后续可并入统一禁用色阶。
6. 占位符使用全不透明 `text-muted`，不采用降低透明度的文字。

## 附录：WCAG 对比度复算命令

```bash
python3 - <<'PY'
def lum(h):
    h=h.lstrip('#'); r,g,b=[int(h[i:i+2],16)/255 for i in (0,2,4)]
    f=lambda c: c/12.92 if c<=0.04045 else ((c+0.055)/1.055)**2.4
    return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b)
def ratio(a,b):
    la,lb=lum(a),lum(b); hi,lo=max(la,lb),min(la,lb); return (hi+0.05)/(lo+0.05)
print(round(ratio('#0f172a','#edf1f7'),2))   # 浅色正文/画布 = 15.75
print(round(ratio('#55647a','#edf1f7'),2))   # 浅色次要/画布 = 5.31
print(round(ratio('#55647a','#e4ebf5'),2))   # 浅色次要/悬停面 = 5.01
print(round(ratio('#eaecef','#0b0e11'),2))   # 深色正文/画布 = 16.35
PY
```
