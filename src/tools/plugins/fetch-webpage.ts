import net from "node:net";
import { selectPassages } from "../../documents.ts";
import { defineTool } from "../registry.ts";

function isPrivateIpv4(ip: string) {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isBlockedHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  const ipKind = net.isIP(host);
  if (ipKind === 4) return isPrivateIpv4(host);
  if (ipKind === 6) {
    if (host === "::1" || host === "::") return true;
    if (host.startsWith("::ffff:")) {
      return isPrivateIpv4(host.slice("::ffff:".length));
    }
    const first = host.split(":")[0];
    if (/^(fc|fd|fe8|fe9|fea|feb)/i.test(first)) return true;
  }
  return false;
}

function validatePublicUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "URL 格式无效" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "仅支持 http 或 https 公开网页链接" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "不支持包含凭据的网页链接" };
  }
  if (isBlockedHost(parsed.hostname)) {
    return { ok: false, error: "禁止访问本机或内网地址" };
  }
  return { ok: true, url: parsed };
}

function decodeHtmlEntities(text: string) {
  return text
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function htmlToMarkdown(html: string) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")).trim()
    : "";

  let text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, code) => {
      return "\n```\n" + decodeHtmlEntities(code.replace(/<[^>]+>/g, "")).trim() + "\n```\n";
    })
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, inner) => {
      const clean = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return `\n${"#".repeat(Number(level))} ${clean}\n`;
    })
    .replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const clean = label.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return clean ? `[${clean}](${href})` : href;
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => {
      return `\n- ${inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}`;
    })
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
      const clean = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return `\n> ${clean}\n`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ");

  text = decodeHtmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, markdown: text };
}

export const tool = defineTool({
  name: "fetch_webpage",
  summary: "抓取公开网页或文档页面并清洗为 Markdown 正文",
  scopes: ["chat", "agent"],
  example: { url: "https://example.com/article", focus: "核心算法" },
  parameters: {
    url: {
      type: "string",
      description: "需要读取的公开 http/https 网页链接",
      required: true,
      maxLength: 1000,
    },
    focus: {
      type: "string",
      description: "可选，长网页优先保留的主题关键词",
      required: false,
      maxLength: 200,
    },
  },
  async execute(args, ctx) {
    const check = validatePublicUrl(String(args.url));
    if (!check.ok) return { error: check.error };

    let response: Response;
    try {
      response = await fetch(check.url.href, {
        headers: {
          "User-Agent": "Noteweave/0.5 (local markdown study assistant)",
          Accept: "text/html,text/plain,text/markdown,application/xhtml+xml",
        },
        signal: AbortSignal.timeout(20000),
      });
    } catch (error) {
      return {
        error:
          "抓取网页失败：" +
          (error instanceof Error ? error.message : String(error)),
      };
    }

    const finalUrl = response.url || check.url.href;
    const finalCheck = validatePublicUrl(finalUrl);
    if (!finalCheck.ok) {
      return { error: "网页重定向到了受限地址：" + finalCheck.error };
    }

    if (!response.ok) {
      return { error: `网页请求返回状态码 ${response.status}` };
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    const isSupportedType =
      !contentType ||
      contentType.includes("text/html") ||
      contentType.includes("text/plain") ||
      contentType.includes("text/markdown") ||
      contentType.includes("application/xhtml+xml");
    if (!isSupportedType) {
      return { error: `不支持的网页内容类型：${contentType}` };
    }

    const raw = (await response.text()).slice(0, 500_000);
    const isHtml =
      contentType.includes("html") || /<!doctype html|<html\b/i.test(raw);
    const { title, markdown } = isHtml
      ? htmlToMarkdown(raw)
      : { title: finalCheck.url.hostname, markdown: raw.trim() };

    if (!markdown) {
      return { error: "网页未提取到有效正文" };
    }

    const focus =
      typeof args.focus === "string"
        ? args.focus
        : (ctx.question ?? "");
    const excerpted = selectPassages(markdown, focus).slice(0, 16000);
    const label = (title || finalCheck.url.hostname) + " — " + finalUrl;
    ctx.addWebSources?.([label]);

    return {
      url: finalUrl,
      title: title || finalCheck.url.hostname,
      chars: excerpted.length,
      content: excerpted,
    };
  },
});
