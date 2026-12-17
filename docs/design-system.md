# Hana 设计系统

> 2026-12 视觉重设计的决策记录。二十个问题的结论落在这里，读代码遇到
> "为什么"时先查这份文档。审计方法与 tell 目录见
> frontend-craft skill 的 `references/`（slop-tells.md / craft-checklist.md）。

## 方向

**实验室记录本（lab notebook）。** 这个产品的世界是"一条曲线 + 一组可核对的
测量值"，视觉语言跟着化验单走：纸面安静、数字是主角、每个读数都用等宽字体
排出来像可以拿尺子量。选它而不用示波器/药房标签方向，是因为它同时满足
"数字可信"和"和旧版 M3 粉紫切干净"，也避开了 2026 的 cream+serif 模板 tell。

**明与暗的关系（Q2/Q13）**：主题跟随系统，但**暗色是参考主题**——这是一个
睡前在昏暗卧室里看两三次的个人健康记录。token 文件暗色先写，亮色是"同一张纸
在日光下"的派生：同色相、同层级、反数值。

## 色板（Q6）

两个身份色，各司其职：

| 角色 | 亮色 | 暗色 | 用在哪 |
|---|---|---|---|
| 墨青 ink teal（主色/信号色） | `#0f6e6e` | `#5ec9c4` | 曲线、主操作、焦点环、选中态 |
| 玫瑰 rose（语义色） | `#a8405a` | `#e8899e` | **只**标记药物/雌激素——化验点、"身体"相关的标签 |

玫瑰粉从旧版的品牌色降级为语义色：它不再画 CTA（那是"粉色按钮 = AI 模板"
的病根），它只回答"这个东西和药有关"。语义色（success/warning/error）从
这两个色相派生，不用框架的 stock rainbow。

全部对比度实测 ≥ 5.1:1（正文档 4.5:1），测量表见 `main.css` 头注释。

## 字体（Q3/Q7/Q19）

- **IBM Plex Sans + IBM Plex Mono**，`@fontsource` 同源打包（latin subset，
  400/500/600 三档），零第三方请求——隐私承诺照旧成立。
- CJK/希伯来/阿拉伯回退系统字体：整套 CJK webfont 是 MB 级，系统渲染已是
  一等公民。
- **所有读数用 `hana-num` utility**（Plex Mono + tabular-nums）：浓度、剂量、
  时间、图表轴刻度。等宽数字让一列数值对齐、可互相核对——这是"实验室
  记录本"方向落在字上的那一笔。

## 尺度

- 圆角（Q12）：卡片 8px（`--radius-hana-card`）、控件 6px（`--radius-hana-control`）。
  pill 只剩一处：DoseForm 的分段控件，因为它的滑块是轨道选择器不是按钮。
- 间距节奏：页面级 `gap-8`（64px 级的组间隔），卡片内 `gap-4`/`p-5`，
  相关行内元素 `gap-2`。三档，跳跃明显，proximity 重新携带信息。
- 深度：hairline + 浅色填充，**零阴影**（token 里就没有 shadow，想用也没有）。
- 类型层级：页面标题 24px semibold、区块标题 14px medium soft 色、正文 14–16px、
  首页浓度读数 60px mono——最重要的东西全页最大，无悬念。

## 布局（Q4/Q8/Q9）

- 桌面：**56rem（896px）内容列 + 224px 带文字侧栏**。曲线屏是产品，给它宽度；
  正文列仍在 45–75 字符带内。侧栏图标+文字，目的地不用猜。
- 移动：底部 4 tab（首页/历史/曲线/更多），min-h-14（56px）触控目标；
  方案/设置/账号收进 `/more` 索引页（Q16），账号页内的 API 密钥与分享拆成
  `/keys` `/share` 独立页——每页只回答一个问题。

## 组件策略（Q11）

Nuxt UI 保留作为行为层（focus trap、键盘导航、模态），外观通过
`--ui-*` 变量 + `app.config.ts` 的 `ui.colors`（指向 `main.css` 里自建的
`hana`/`hana-rose`/`hana-ok`/`hana-amber`/`hana-err` 色阶）整体覆盖。
手写只出现在 Nuxt UI 表达不了的地方：HanaMark（logo）、Sparkline、PkChart。

## 图表（Q15）

PkChart 保留手绘 canvas（渲染保真度是这一页存在的理由），改动：
- 颜色全部读 CSS 变量（`--hana-signal`/`--hana-rose`/`--hana-ink-soft`…），
  主题切换即时生效，`color-mix` 生成填充透明度。
- 轴刻度 12px mono，y 轴单位 `pg/mL` 标在绘图区右上角（左侧会与刻度值相撞）。
- 曲线下方一行**文字摘要**（起日、峰值、当前），canvas 的 `aria-label`
  也用它——图表不是读数的唯一途径。

## 品牌标志与仪表（Q18）

`HanaMark.vue`：24px 网格单色线稿小瓶，`currentColor` 跟随主题。
取代 legacy 的 36px 像素画（硬编码 `#e06a86`/`#8e5cc7`，`<title>` 还写着 Kira）。

`VialGauge.vue`（首页）：**液面就是读数**。移植 legacy `vialLevel.ts` 的
算术——非线性填充曲线锚定在应用自己的带界（100 pg/mL → 70% 满、
200 pg/mL → 满溢），治疗带占据仪表上半部而不是线性刻度的中部。
液体是玫瑰色（激素的语义色），右侧两条 hairline 刻度标出 100/200 目标带；
超过 200 pg/mL 时管口溢出一粒液滴。`shape-rendering: crispEdges` 让它读作
仪表 sprite 而非插画——实验室美学的一部分。曲线是模型的故事（墨青），
小瓶是身体里的物质（玫瑰），这组对色就是首页的全部色彩叙事。

## 已知取舍

- 系统字体回退在部分 Android 上与 Plex 字宽不严格一致（CJK 不受影响，
  拉丁 subset 覆盖界面文字的主要语种）。
- `history.vue` 的日期分组标题仍是 14px——与正文同级，靠颜色（soft）区分。
  提级过一次（16px）后视觉过重，回退。
- 分段控件（DoseForm 路由选择）是全站唯一的 pill，其滑块语义成立；
  若未来出现第二个 pill 需求，先回来读这一段。
