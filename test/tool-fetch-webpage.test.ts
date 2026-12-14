import test from "node:test";
import assert from "node:assert/strict";
import { tool as fetchWebpage } from "../src/tools/plugins/fetch-webpage.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

test("fetch_webpage 拦截私网/本机/非 HTTP 链接及不安全重定向", async (t) => {
  const registry = createToolRegistry([], [fetchWebpage]);
  const used = new Set<string>();

  for (const badUrl of [
    "http://127.0.0.1/admin",
    "http://localhost:8080/secret",
    "http://192.168.1.10/router",
    "http://10.0.0.1/internal",
    "http://[::1]/loopback",
    "file:///etc/passwd",
  ]) {
    const res = await registry.executeCall(
      { action: "fetch_webpage", url: badUrl },
      { root: ".", registerCandidate() {} },
      used,
      "chat",
    );
    assert.equal(res.handled, true);
    if (res.handled) {
      assert.match(String((res.outcome as { error: string }).error), /禁止|仅支持/);
    }
  }

  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    url: "http://127.0.0.1/metadata",
    headers: new Headers({ "content-type": "text/html" }),
    text: async () => "<html><body>secret</body></html>",
  }));

  const redirected = await registry.executeCall(
    { action: "fetch_webpage", url: "https://example.org/redirect" },
    { root: ".", registerCandidate() {} },
    used,
    "chat",
  );
  if (redirected.handled) {
    assert.match(
      String((redirected.outcome as { error: string }).error),
      /受限地址/,
    );
  }
});

test("fetch_webpage 将 HTML 清洗为 Markdown 并记录来源", async (t) => {
  const registry = createToolRegistry([], [fetchWebpage]);
  const used = new Set<string>();
  const webSources: string[] = [];

  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const u = String(url);
    if (u.includes("binary")) {
      return new Response("binary", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }
    return new Response(
      [
        "<html><head><title>Dijkstra &amp; Shortest Path</title></head>",
        "<body>",
        "<nav>导航栏跳过</nav>",
        "<script>console.log('bad')</script>",
        "<h1>Dijkstra 算法</h1>",
        "<p>要求所有边权非负，详见<a href=\"https://example.org/proof\">证明</a>。</p>",
        "<ul><li>初始化距离</li><li>贪心松弛</li></ul>",
        "<pre><code>dist[s] = 0;</code></pre>",
        "<footer>页脚跳过</footer>",
        "</body></html>",
      ].join(""),
      {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      },
    );
  });

  const ok = await registry.executeCall(
    { action: "fetch_webpage", url: "https://example.org/dijkstra" },
    {
      root: ".",
      registerCandidate() {},
      addWebSources: (s) => webSources.push(...s),
    },
    used,
    "chat",
  );
  assert.equal(ok.handled, true);
  if (ok.handled) {
    const out = ok.outcome as { title: string; content: string };
    assert.equal(out.title, "Dijkstra & Shortest Path");
    assert.match(out.content, /# Dijkstra 算法/);
    assert.match(out.content, /\[证明\]\(https:\/\/example\.org\/proof\)/);
    assert.match(out.content, /- 初始化距离/);
    assert.match(out.content, /```\ndist\[s\] = 0;\n```/);
    assert.doesNotMatch(out.content, /导航栏跳过|console\.log|页脚跳过/);
    assert.equal(
      webSources[0],
      "Dijkstra & Shortest Path — https://example.org/dijkstra",
    );
  }

  const pdfRes = await registry.executeCall(
    { action: "fetch_webpage", url: "https://example.org/binary.pdf" },
    { root: ".", registerCandidate() {} },
    used,
    "chat",
  );
  if (pdfRes.handled) {
    assert.match(String((pdfRes.outcome as { error: string }).error), /不支持/);
  }
});
