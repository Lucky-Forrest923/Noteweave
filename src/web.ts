import { apiBase, modelName, modelKey } from "./model.ts";

export async function webSearch(query: string) {
  const endpoint = new URL(apiBase);
  if (
    !modelKey ||
    endpoint.protocol !== "https:" ||
    !/(^|\.)aliyuncs\.com$/.test(endpoint.hostname)
  )
    throw Error(
      "联网检索需要百炼端点和 API Key，请在模型设置中选择 Qwen3.8 并填写密钥",
    );
  const response = await fetch(
    new URL("/api/v1/services/aigc/multimodal-generation/generation", endpoint),
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + modelKey,
        "Content-Type": "application/json",
        "X-DashScope-SSE": "enable",
      },
      body: JSON.stringify({
        model: modelName,
        input: { messages: [{ role: "user", content: [{ text: query }] }] },
        parameters: {
          enable_search: true,
          enable_thinking: false,
          incremental_output: true,
          search_options: {
            forced_search: true,
            search_strategy: "turbo",
            enable_source: true,
          },
        },
      }),
      signal: AbortSignal.timeout(180000),
    },
  );
  if (!response.ok)
    throw Error(
      "百炼联网搜索失败：" +
        response.status +
        " " +
        (await response.text()).slice(0, 320),
    );
  const raw = await response.text();
  const frames = raw
    .split(/\r?\n/)
    .filter((s) => s.startsWith("data:"))
    .map((s) => s.slice(5).trim())
    .filter((s) => s && s !== "[DONE]");
  const references = new Map<string, string>();
  let report = "";
  for (const frame of frames.length ? frames : [raw]) {
    const event = JSON.parse(frame);
    if (event.code)
      throw Error("百炼联网搜索：" + event.code + " " + event.message);
    const output = event.output;
    for (const item of output?.search_info?.search_results ?? []) {
      if (typeof item.url === "string" && /^https?:\/\//i.test(item.url))
        references.set(item.url, String(item.title || item.url));
    }
    const content = output?.choices?.[0]?.message?.content;
    if (Array.isArray(content))
      for (const piece of content) report += piece.text ?? "";
    else if (typeof content === "string") report += content;
  }
  if (!references.size)
    throw Error("百炼未返回搜索来源，本次无法提供可核实的联网结论");
  return {
    query,
    report: report.slice(0, 16000),
    sources: [...references]
      .slice(0, 20)
      .map(([url, title]) => ({ url, title })),
  };
}
