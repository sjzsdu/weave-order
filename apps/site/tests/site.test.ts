/**
 * 官网构建产物的体检。
 *
 * 官网是营销站，坏掉的代价不对称：链接 404、canonical 丢失、JSON-LD 语法错误，
 * 搜索引擎和用户都会立刻发现，而这些问题在代码里看不出来。
 * 所以对构建产物直接做体检：文件在不在、链接通不通、元信息齐不齐。
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const distDir = resolve(fileURLToPath(new URL("../dist", import.meta.url)));

/** 站点该有的页面（与旧站地址一致，改地址要连 sitemap 一起改）。 */
const PAGES = [
  "index.html",
  "pricing.html",
  "signup.html",
  "download.html",
  "login.html",
  "legal.html",
  "404.html",
  "docs/index.html",
  "docs/quickstart.html",
  "docs/signup.html",
  "docs/import.html",
  "docs/approvals.html",
  "docs/quotes.html",
  "docs/printing.html",
  "docs/agent.html",
  "docs/security.html",
  "docs/faq.html",
  "guides/textile-erp-selection.html",
  "guides/fabric-quotation-software.html",
  "guides/sample-follow-up.html",
  "guides/textile-reconciliation.html",
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const htmlFiles = existsSync(distDir) ? walk(distDir).filter((f) => f.endsWith(".html")) : [];

/** 正则里的字面量要转义，锚点名可能含特殊字符。 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 解析站内链接：绝对路径、相对路径和纯 `#hash` 都支持；外链返回 null。
 * 返回目标文件与 fragment，供「文件存在」和「锚点存在」两项断言共用。
 */
function resolveInternalHref(
  href: string,
  fromFile: string,
): { file: string; hash: string } | null {
  const hashIndex = href.indexOf("#");
  const hash = hashIndex < 0 ? "" : href.slice(hashIndex + 1);
  const rawPath = hashIndex < 0 ? href : href.slice(0, hashIndex);
  if (/^(https?:)?\/\//.test(rawPath) || /^(mailto|tel|data):/i.test(rawPath)) return null;
  const pathname = rawPath.split("?")[0] ?? "";
  if (!pathname && !hash) return null;

  const base = pathname
    ? pathname.startsWith("/")
      ? join(distDir, pathname.slice(1))
      : resolve(dirname(fromFile), pathname)
    : fromFile;
  // Astro 把 /dir/ 产出为 /dir/index.html，两种形态都认。
  const file =
    !existsSync(base) && existsSync(join(base, "index.html")) ? join(base, "index.html") : base;
  return { file, hash };
}

describe("官网构建产物", () => {
  it("每个页面都产出了", () => {
    for (const page of PAGES) {
      expect(existsSync(join(distDir, page)), `缺少 ${page}`).toBe(true);
    }
    expect(htmlFiles.length).toBe(PAGES.length);
  });

  it("每页都有 title、description、canonical", () => {
    for (const page of PAGES) {
      const html = readFileSync(join(distDir, page), "utf8");
      expect(html, `${page} 缺 title`).toMatch(/<title>[^<]+<\/title>/);
      expect(html, `${page} 缺 description`).toMatch(
        /<meta[^>]*name="description"[^>]*content="[^"]+"/,
      );
      if (page !== "404.html") {
        expect(html, `${page} 缺 canonical`).toMatch(
          /<link[^>]*rel="canonical"[^>]*href="https?:\/\//,
        );
      }
    }
  });

  it("JSON-LD 都是合法 JSON", () => {
    for (const page of PAGES) {
      const html = readFileSync(join(distDir, page), "utf8");
      for (const match of html.matchAll(
        /<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi,
      )) {
        expect(() => {
          JSON.parse(match[1]);
        }, `${page} 的 JSON-LD 解析失败`).not.toThrow();
      }
    }
  });

  it("站内链接都指向存在的文件，锚点都指向存在的 id", () => {
    const broken: string[] = [];
    const brokenAnchors: string[] = [];
    for (const file of htmlFiles) {
      const html = readFileSync(file, "utf8");
      const from = relative(distDir, file);
      for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const href = match[1];
        const target = resolveInternalHref(href, file);
        if (!target) continue;
        if (!existsSync(target.file)) {
          broken.push(`${from} → ${href}`);
          continue;
        }
        if (!target.hash) continue;
        const targetHtml = readFileSync(target.file, "utf8");
        const hasId = new RegExp(`\\bid=["']${escapeRegExp(target.hash)}["']`).test(targetHtml);
        if (!hasId) brokenAnchors.push(`${from} → ${href}`);
      }
    }
    expect(broken, `站内链接指向不存在的文件：\n${broken.join("\n")}`).toEqual([]);
    expect(brokenAnchors, `站内锚点指向不存在的 id：\n${brokenAnchors.join("\n")}`).toEqual([]);
  });

  it("全站导航与主 CTA 文案一致，试用时长口径统一", () => {
    const navLabels = ["能做什么", "价格", "帮助文档", "下载", "常见问题"];
    for (const page of PAGES.filter((p) => p !== "404.html")) {
      const html = readFileSync(join(distDir, page), "utf8");
      for (const label of navLabels) {
        expect(html, `${page} 的导航缺 ${label}`).toContain(`>${label}</a>`);
      }
      expect(html, `${page} 的工作台入口文案不一致`).toContain(
        'data-login="site-nav">进入工作台</a>',
      );
      expect(html, `${page} 的主 CTA 文案不一致`).toContain('data-cta="nav">免费试用</a>');
      expect(html, `${page} 仍有旧的试用时长`).not.toContain("14 天试用");
    }

    const home = readFileSync(join(distDir, "index.html"), "utf8");
    expect(home).toContain("3 天试用");
    expect(home).toContain("已发 450 / 1,000 米");
    expect(home).toContain("未发 550 · 含占用 150");
  });

  it("登录入口直达工作台，不经过中间登录页", () => {
    for (const page of ["index.html", "signup.html", "login.html", "404.html"]) {
      const html = readFileSync(join(distDir, page), "utf8");
      const links = [...html.matchAll(/<a\b[^>]*data-login="[^"]+"[^>]*>/g)].map(
        (match) => match[0],
      );
      expect(links.length, `${page} 缺工作台入口`).toBeGreaterThan(0);
      for (const link of links) {
        const href = link.match(/href="([^"]+)"/)?.[1];
        expect(href, `${page} 的工作台入口`).toBe("https://app.wnbgj.com/");
      }
    }
  });

  it("sitemap 覆盖全部可索引页面", () => {
    const sitemap = readFileSync(join(distDir, "sitemap.xml"), "utf8");
    const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locations.length).toBe(20);
    for (const page of PAGES.filter((p) => p !== "404.html")) {
      const path = page === "index.html" ? "/" : page === "docs/index.html" ? "/docs/" : `/${page}`;
      expect(
        locations.some((loc) => loc.endsWith(path)),
        `sitemap 少了 ${path}`,
      ).toBe(true);
    }
  });

  it("指南页：单 h1、正文够长、结构化数据与转化入口都在", () => {
    const guides = PAGES.filter((page) => page.startsWith("guides/"));
    expect(guides.length).toBeGreaterThan(0);
    for (const page of guides) {
      const html = readFileSync(join(distDir, page), "utf8");
      const text = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ");
      const cjk = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
      expect((html.match(/<h1[\s>]/g) ?? []).length, `${page} 的 h1 数量`).toBe(1);
      expect(cjk, `${page} 的中文字数`).toBeGreaterThanOrEqual(800);
      expect(html, `${page} 缺 FAQPage`).toContain("FAQPage");
      expect(html, `${page} 缺 CTA 埋点`).toMatch(/data-cta="(nav|hero|docs)"/);
    }
  });

  it("给 AI 助手的摘要与抓取规则都在", () => {
    expect(existsSync(join(distDir, "llms.txt"))).toBe(true);
    const robots = readFileSync(join(distDir, "robots.txt"), "utf8");
    expect(robots).toMatch(/Sitemap: https?:\/\//);
    expect(robots).toMatch(/GPTBot/);
  });

  it("每页都有站内搜索入口，构建产物带搜索索引", () => {
    expect(existsSync(join(distDir, "search-index.json")), "缺少搜索索引").toBe(true);
    for (const page of PAGES.filter((p) => p !== "404.html")) {
      const html = readFileSync(join(distDir, page), "utf8");
      expect(html, `${page} 缺搜索按钮`).toContain("data-search-open");
      expect(html, `${page} 缺搜索对话框`).toContain('id="siteSearch"');
      expect(html, `${page} 缺搜索输入框`).toContain('id="searchInput"');
    }
    // 帮助中心目录的输入框要能被脚本接管（筛选 + Enter 升级为全文搜索）
    expect(readFileSync(join(distDir, "docs/index.html"), "utf8")).toContain('id="docSearch"');
  });
});
