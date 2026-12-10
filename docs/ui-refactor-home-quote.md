# 官网首页 / 客户报价 / 公开样卡 UI 重排报告

> 视觉基准：`.final-state/ui/mockups/site/home/home.html`、`.final-state/ui/mockups/quote/public-quote/public-quote.html`、`.final-state/ui/mockups/quote/sample-card/sample-card.html`
>
> 本次未修改 `.final-state/`、`apps/web`、`apps/admin`、`packages/schema`。

## 1. 改动范围

| 页面 | 主要文件 | 结果 |
| --- | --- | --- |
| 官网首页 | `apps/site/src/pages/index.astro`、`index.module.css`、`components/Header.*`、`components/Footer.*` | 64px 导航 + 双栏首屏 + 三张能力卡 + 54px 页脚；仅首页启用新页头页脚，其余静态页保持原样 |
| 客户报价 | `apps/quote/app/[token]/quote-client.tsx`、`quote.module.css`、`app/globals.css`、`src/i18n.ts` | 880px 单据、状态胶囊、三方信息、明细表、条款/说明、签署/印章、状态 Banner、底部动作区 |
| 公开样卡 | `apps/quote/app/sample/[token]/page.tsx`、`sample-client.tsx`、`sample.module.css` | 390px 手机画布、品牌栏、主图/占位图、规格卡、业务员卡、隐私提示、吸底联系按钮 |

业务逻辑保持不变：报价页仍走 SSR + `/s/[token]` 无登录只读；接受/提问仍是原接口，改为弹层；样卡仍只展示 `PublicSampleCard` 白名单字段；官网仍是 Astro 静态产出、sitemap 与搜索索引照常生成。

## 2. 桌面 / 手机截图

截图目录：`.screenshots/final-ui/`

| 页面 | 桌面 1440×900 | 手机 390×844 |
| --- | --- | --- |
| 官网首页 | `.screenshots/final-ui/home-desktop.png` | `.screenshots/final-ui/home-mobile.png` |
| 客户报价 | `.screenshots/final-ui/quote-desktop.png` | `.screenshots/final-ui/quote-mobile.png` |
| 公开样卡 | `.screenshots/final-ui/sample-desktop.png` | `.screenshots/final-ui/sample-mobile.png` |

同尺寸效果图渲染（仅供对照，不参与提交）：

- `.screenshots/final-ui/mock-home-desktop.png` / `.screenshots/final-ui/mock-home-mobile.png`
- `.screenshots/final-ui/mock-quote-desktop.png` / `.screenshots/final-ui/mock-quote-mobile.png`
- `.screenshots/final-ui/mock-sample-mobile.png`

> 截图属于本地验收产物，按仓库约定不入库（见 `.gitignore` 中「本地 UI 验收/截图临时脚本与产物」段），因此这里只给路径，不做可点击链接。

## 3. 测试结果

### 官网 `apps/site`

```bash
pnpm typecheck   # 0 errors
pnpm test        # 4 files / 33 tests passed
```

构建输出：

- 21 个页面构建成功。
- `sitemap.xml` 20 条地址。
- `search-index.json` 20 页 / 185 节。
- 部署期渲染用例通过：备案号配置后可见、未配置不露 `__WEAVE_` 占位符；换域名后 canonical / OG / sitemap / robots / llms / 统计同步；重启可回退默认域名。

### 报价与样卡 `apps/quote`

```bash
pnpm typecheck   # 0 errors
pnpm test        # 3 files / 15 tests passed
```

### 运行态检查

- `GET /` → 200（Astro preview）。
- `GET /s/<quoteToken>` → 200，SSR 正常渲染报价单。
- `GET /s/sample/<sampleToken>` → 200，SSR 正常渲染样卡。
- Playwright 390px 检查：三个页面 `documentElement.scrollWidth === 390`，无横向滚动。
- 三个页面均无 `pageerror` / `console.error`。

> 生产模式启动报价应用必须显式设置 `QUOTE_API_BASE_URL`（这是项目既有设计，未在本次改动中放宽）：未设置时会显示「暂时无法打开报价」，而不是把所有链接误报成失效。截图使用：
> `QUOTE_API_BASE_URL=http://localhost:3000 NEXT_PUBLIC_QUOTE_API_BASE_URL=http://localhost:3000 PUBLIC_APP_URL=http://localhost:5174 pnpm start`。

## 4. 未对齐点 / 数据边界

### 4.1 报价页：schema 缺字段导致的留白

`CustomerQuoteView` 目前只有：报价号、租户名、客户名、币种、明细（描述/数量/单位/单价/行金额）、小计/合计、有效期。因此：

- 明细「颜色」列固定显示 `—`，没有颜色数据。
- 没有规格/克重/门幅副行，没有税率、运费、版本号行。
- 顶部副标题只能使用「客户名 · 客户专属报价」，没有 mockup 里的报价主题（如「秋冬打样 · 全棉斜纹 / 天丝混纺」）。
- 顶部状态胶囊来自真实 `valid / confirmed / expired` 状态；mockup 右上角的「演示 / 已确认 / 已过期」是效果图里的演示切换器，未实现为产品控件。
- mockup 右下角的「说明」悬浮按钮是效果图标注控件，未实现。

这些没有用假数据补齐，避免客户把演示字段当成真实报价内容。若后续 schema 增加颜色、规格、税率/运费、版本号，可在现有表格与合计区直接补列/补行。

### 4.2 公开样卡：schema 缺字段

`PublicSampleCard` 只返回：样品编号、名称、成分、颜色、克重、品类、主图 URL、业务员姓名/电话。因此：

- 没有租户名：品牌栏固定显示「织序 · 公开样卡」，mockup 的「织序 · 云锦纺织」无法还原。
- 没有门幅：规格卡只有成分/颜色/克重/品类四行。
- 没有归档状态：右上角固定展示「在售」胶囊；如果后端未来返回状态，应改为数据驱动。
- 没有多图列表：只展示主图；当前测试样品无可用主图，因此显示 CSS 织物占位图，未伪造图片。
- 没有归档/失效状态文案；链接失效时走既有错误页。

### 4.3 首页：保留的搜索入口

- 桌面导航比 mockup 多一个搜索图标。原因是现有站点测试要求首页存在 `[data-search-open]`，且搜索是既有站内能力；该按钮保留点击入口，未删除。
- 手机端隐藏搜索、保留「登录」，避免窄屏下品牌 + 搜索 + 登录 + 试用四个元素拥挤；mockup 的手机截图本身没有响应式规则，会出现内容横向溢出，因此手机版按可用性重排。

### 4.4 手机布局差异（有意为之）

- mockup 的 `home.html`、`public-quote.html`、`sample-card.html` 都是固定宽度桌面稿，390px 下会横向溢出或裁切。
- 实现补了 `max-width` 断点：
  - 首页首屏在手机端改为单列，两张示意卡由叠放改为上下排列，避免输入卡的颜色/数量被报价卡遮住。
  - 报价页手机端单据头改为上下排列，报价号/有效期整行展示，页脚两段信息纵向排列，避免长编号顶出纸张。
  - 样卡页保持 390px 手机画布，桌面端居中展示。

## 5. 截图数据说明

截图使用本地 dev 库中的现有报价/样品数据。为打开 `/s/[token]`，在本地 dev 库生成了一条报价分享记录（只增加分享链接与访问记录，不改报价金额、状态或客户数据）。未对生产租户发起写请求。
