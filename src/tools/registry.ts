import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Part } from "../model.ts";

export type ParamType = "string" | "number" | "boolean" | "string[]";

export type ParamSpec = {
  type: ParamType;
  description: string;
  required?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  enum?: readonly string[];
};

export type ToolParamsSchema = Record<string, ParamSpec>;
export type ToolScope = "chat" | "agent";

export type NoteHit = {
  path: string;
  excerpt: string;
  score?: number;
};

export type NotePage = {
  path: string;
  excerpt: string;
};

export type ToolExecutionContext = {
  root: string;
  scope?: string;
  session?: string;
  question?: string;
  archived?: string[];
  registerCandidate(hit: NoteHit): void;
  recordReadPage?(page: NotePage): void;
  appendContextParts?(parts: Part[]): void;
  addWebSources?(sources: string[]): void;
};

export type ToolDefinition = {
  name: string;
  summary: string;
  parameters: ToolParamsSchema;
  scopes?: readonly ToolScope[];
  example?: Record<string, unknown>;
  dedupe?: boolean;
  trackAsPrimaryTool?: "always" | "if_unset";
  invalidMessage?: string;
  dedupeKey?: (args: Record<string, unknown>) => string;
  execute: (
    args: Record<string, unknown>,
    ctx: ToolExecutionContext,
  ) => Promise<unknown> | unknown;
};

export type ToolCallOutcome =
  | { handled: false }
  | {
      handled: true;
      action: string;
      args: Record<string, unknown>;
      key: string;
      duplicate: boolean;
      outcome: unknown;
      trackAsPrimaryTool: "always" | "if_unset";
    };

export function defineTool(def: ToolDefinition): ToolDefinition {
  return def;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeActionPayload(
  raw: unknown,
): { action: string; args: Record<string, unknown> } | null {
  if (!isPlainObject(raw)) return null;
  const actionRaw =
    typeof raw.action === "string"
      ? raw.action
      : typeof raw.tool === "string"
        ? raw.tool
        : "";
  const action = actionRaw.trim();
  if (!action) return null;

  let nested: Record<string, unknown> = {};
  if (isPlainObject(raw.args)) {
    nested = { ...raw.args };
  } else if (isPlainObject(raw.arguments)) {
    nested = { ...raw.arguments };
  } else if (typeof raw.arguments === "string") {
    try {
      const parsed: unknown = JSON.parse(raw.arguments);
      if (isPlainObject(parsed)) nested = { ...parsed };
    } catch {
      // Ignore unparseable arguments string; schema validation will report missing fields.
    }
  }

  const args: Record<string, unknown> = { ...nested };
  for (const [key, val] of Object.entries(raw)) {
    if (
      key === "action" ||
      key === "tool" ||
      key === "args" ||
      key === "arguments"
    )
      continue;
    args[key] = val;
  }
  return { action, args };
}

export function validateToolArgs(
  schema: ToolParamsSchema,
  rawArgs: Record<string, unknown>,
  invalidMessage?: string,
):
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string } {
  const value: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(schema)) {
    const rawVal = rawArgs[key];
    if (rawVal === undefined || rawVal === null) {
      if (spec.required) {
        return { ok: false, error: invalidMessage ?? `缺少必要参数：${key}` };
      }
      continue;
    }

    if (spec.type === "string") {
      if (typeof rawVal !== "string") {
        return {
          ok: false,
          error: invalidMessage ?? `参数 ${key} 需要字符串`,
        };
      }
      const trimmed = rawVal.trim().slice(0, spec.maxLength ?? 500);
      if (!trimmed) {
        if (spec.required) {
          return {
            ok: false,
            error: invalidMessage ?? `参数 ${key} 不能为空`,
          };
        }
        continue;
      }
      if (spec.enum && !spec.enum.includes(trimmed)) {
        return {
          ok: false,
          error:
            invalidMessage ??
            `参数 ${key} 必须为 ${spec.enum.join(" / ")} 之一`,
        };
      }
      value[key] = trimmed;
      continue;
    }

    if (spec.type === "number") {
      const num =
        typeof rawVal === "number"
          ? rawVal
          : typeof rawVal === "string" && rawVal.trim() !== ""
            ? Number(rawVal)
            : Number.NaN;
      if (!Number.isFinite(num)) {
        return {
          ok: false,
          error: invalidMessage ?? `参数 ${key} 需要有效数字`,
        };
      }
      if (
        (spec.min !== undefined && num < spec.min) ||
        (spec.max !== undefined && num > spec.max)
      ) {
        return {
          ok: false,
          error: invalidMessage ?? `参数 ${key} 超出允许范围`,
        };
      }
      value[key] = num;
      continue;
    }

    if (spec.type === "boolean") {
      if (typeof rawVal !== "boolean") {
        return {
          ok: false,
          error: invalidMessage ?? `参数 ${key} 需要布尔值`,
        };
      }
      value[key] = rawVal;
      continue;
    }

    if (spec.type === "string[]") {
      if (
        !Array.isArray(rawVal) ||
        !rawVal.every((item) => typeof item === "string")
      ) {
        return {
          ok: false,
          error: invalidMessage ?? `参数 ${key} 需要字符串数组`,
        };
      }
      const items = rawVal
        .map((item) => item.trim().slice(0, spec.maxLength ?? 500))
        .filter(Boolean);
      if (spec.required && !items.length) {
        return {
          ok: false,
          error: invalidMessage ?? `参数 ${key} 不能为空数组`,
        };
      }
      if (spec.enum && items.some((item) => !spec.enum!.includes(item))) {
        return {
          ok: false,
          error:
            invalidMessage ??
            `参数 ${key} 元素必须为 ${spec.enum.join(" / ")} 之一`,
        };
      }
      if (items.length) value[key] = items;
    }
  }
  return { ok: true, value };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort((a, b) => a.localeCompare(b, "en"))) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function stableToolKey(
  name: string,
  args: Record<string, unknown>,
): string {
  return JSON.stringify([name, canonicalize(args)]);
}

export function toJsonSchema(tool: ToolDefinition) {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const [key, spec] of Object.entries(tool.parameters)) {
    if (spec.required) required.push(key);
    if (spec.type === "string[]") {
      properties[key] = {
        type: "array",
        items: {
          type: "string",
          ...(spec.enum ? { enum: [...spec.enum] } : {}),
        },
        description: spec.description,
      };
    } else if (spec.type === "number") {
      properties[key] = {
        type: "number",
        description: spec.description,
        ...(spec.min !== undefined ? { minimum: spec.min } : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
      };
    } else if (spec.type === "boolean") {
      properties[key] = { type: "boolean", description: spec.description };
    } else {
      properties[key] = {
        type: "string",
        description: spec.description,
        ...(spec.enum ? { enum: [...spec.enum] } : {}),
        ...(spec.maxLength !== undefined ? { maxLength: spec.maxLength } : {}),
      };
    }
  }
  return {
    name: tool.name,
    description: tool.summary,
    parameters: {
      type: "object" as const,
      properties,
      required,
    },
  };
}

let cachedPlugins: ToolDefinition[] | undefined;

function isToolDefinition(value: unknown): value is ToolDefinition {
  return (
    isPlainObject(value) &&
    typeof value.name === "string" &&
    value.name.trim() !== "" &&
    typeof value.summary === "string" &&
    isPlainObject(value.parameters) &&
    typeof value.execute === "function"
  );
}

export async function loadPluginTools(options?: {
  reload?: boolean;
  dir?: string;
}): Promise<ToolDefinition[]> {
  const customDir = options?.dir ?? process.env.NOTE_PLUGIN_DIR;
  if (!customDir && !options?.reload && cachedPlugins) {
    return cachedPlugins;
  }
  const dir =
    customDir ?? fileURLToPath(new URL("./plugins", import.meta.url));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    if (!customDir) cachedPlugins = [];
    return [];
  }
  const files = fs
    .readdirSync(dir)
    .filter(
      (name) =>
        (name.endsWith(".ts") || name.endsWith(".js")) &&
        !name.startsWith(".") &&
        !name.startsWith("_") &&
        !name.endsWith(".d.ts") &&
        !name.endsWith(".test.ts"),
    )
    .sort((a, b) => a.localeCompare(b, "en"));

  const loaded: ToolDefinition[] = [];
  for (const name of files) {
    const mod = (await import(
      pathToFileURL(path.join(dir, name)).href
    )) as Record<string, unknown>;
    const candidate = mod.tool ?? mod.default;
    if (!isToolDefinition(candidate)) {
      throw Error(`插件工具 ${name} 缺少有效的 tool 导出`);
    }
    loaded.push(candidate);
  }
  if (!customDir) cachedPlugins = loaded;
  return loaded;
}

function placeholderForSpec(key: string, spec: ParamSpec): unknown {
  if (spec.enum?.length) return spec.enum[0];
  if (spec.type === "number") return spec.min ?? 1;
  if (spec.type === "boolean") return true;
  if (spec.type === "string[]") return [key];
  return spec.description.slice(0, 12) || key;
}

export function createToolRegistry(
  builtinTools: ToolDefinition[],
  pluginTools: ToolDefinition[] = [],
) {
  const byName = new Map<string, ToolDefinition>();
  const pluginNames = new Set<string>();
  const ordered: ToolDefinition[] = [];

  for (const tool of builtinTools) {
    if (byName.has(tool.name)) throw Error(`重复的工具名称：${tool.name}`);
    byName.set(tool.name, tool);
    ordered.push(tool);
  }
  for (const tool of pluginTools) {
    if (byName.has(tool.name)) throw Error(`重复的工具名称：${tool.name}`);
    byName.set(tool.name, tool);
    pluginNames.add(tool.name);
    ordered.push(tool);
  }

  function supportsScope(tool: ToolDefinition, scope?: ToolScope) {
    if (!scope) return true;
    return (tool.scopes ?? ["chat"]).includes(scope);
  }

  return {
    get(name: string) {
      return byName.get(name);
    },
    list(scope?: ToolScope) {
      return ordered.filter((t) => supportsScope(t, scope));
    },
    formatPromptCatalog(scope: ToolScope, includeBuiltins = false) {
      const items = ordered.filter(
        (t) =>
          supportsScope(t, scope) && (includeBuiltins || pluginNames.has(t.name)),
      );
      return items
        .map((tool) => {
          const exampleArgs: Record<string, unknown> = {};
          if (tool.example) {
            Object.assign(exampleArgs, tool.example);
          } else {
            for (const [k, spec] of Object.entries(tool.parameters)) {
              if (spec.required) exampleArgs[k] = placeholderForSpec(k, spec);
            }
          }
          return `- ${tool.summary}：${JSON.stringify({
            action: tool.name,
            ...exampleArgs,
          })}`;
        })
        .join("\n");
    },
    async executeCall(
      rawAction: unknown,
      ctx: ToolExecutionContext,
      usedKeys: Set<string>,
      scope?: ToolScope,
    ): Promise<ToolCallOutcome> {
      const normalized = normalizeActionPayload(rawAction);
      if (!normalized) return { handled: false };
      const tool = byName.get(normalized.action);
      if (!tool || !supportsScope(tool, scope)) return { handled: false };

      const checked = validateToolArgs(
        tool.parameters,
        normalized.args,
        tool.invalidMessage,
      );
      const effectiveArgs = checked.ok ? checked.value : normalized.args;
      const key = tool.dedupeKey
        ? tool.dedupeKey(effectiveArgs)
        : stableToolKey(tool.name, effectiveArgs);

      let duplicate = false;
      let outcome: unknown;
      if (tool.dedupe !== false && usedKeys.has(key)) {
        duplicate = true;
        outcome = { error: "相同操作已执行，请换关键词或使用已有资料" };
      } else if (!checked.ok) {
        outcome = { error: checked.error };
      } else {
        outcome = await tool.execute(checked.value, ctx);
      }
      usedKeys.add(key);

      return {
        handled: true,
        action: tool.name,
        args: effectiveArgs,
        key,
        duplicate,
        outcome,
        trackAsPrimaryTool: tool.trackAsPrimaryTool ?? "if_unset",
      };
    },
  };
}
