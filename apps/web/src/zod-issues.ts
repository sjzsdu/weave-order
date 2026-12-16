/**
 * Zod 校验失败的可读化。
 *
 * 前端发请求前会用契约里的同一份 Schema 校验（见 `packages/core` 的 api-client）。
 * 校验失败时抛的是 ZodError，它的 `message` 是 issues 的 JSON 字符串：
 * 直接渲染到界面会变成 `[{"origin":"string","code":"too_big",...}]`。
 *
 * 这里只做两件事：按 path 把错误归到字段、把英文 issue 翻成一句人话。
 */
export interface ZodIssueSummary {
  /** 第一个 path 片段（顶层字段名）；无 path 时为空串。 */
  path: string;
  /** 原始 message：Schema 里显式写的中文会原样保留。 */
  message: string;
  code: string | null;
  /** `too_big` 的上限（字符数），其它情况为 null。 */
  maximum: number | null;
  /** `too_small` 的下限，其它情况为 null。 */
  minimum: number | null;
}

export function zodIssueList(error: unknown): ZodIssueSummary[] | null {
  if (!error || typeof error !== "object") return null;
  const issues = (error as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return null;
  const list: ZodIssueSummary[] = [];
  for (const issue of issues) {
    if (!issue || typeof issue !== "object") continue;
    const raw = issue as {
      path?: unknown;
      message?: unknown;
      code?: unknown;
      maximum?: unknown;
      minimum?: unknown;
    };
    if (typeof raw.message !== "string") continue;
    list.push({
      path: Array.isArray(raw.path) && raw.path.length > 0 ? String(raw.path[0]) : "",
      message: raw.message,
      code: typeof raw.code === "string" ? raw.code : null,
      maximum: typeof raw.maximum === "number" ? raw.maximum : null,
      minimum: typeof raw.minimum === "number" ? raw.minimum : null,
    });
  }
  return list.length > 0 ? list : null;
}

/**
 * 把单条 issue 说成人话。`label` 是字段中文名（例如「客户名称」）。
 *
 * Schema 里显式写的中文 message 优先透传——那些文案本来就是给用户看的。
 */
export function zodIssueText(issue: ZodIssueSummary, label: string): string {
  if (/[\u4e00-\u9fa5]/.test(issue.message)) return issue.message;
  if (issue.code === "too_big" && issue.maximum !== null) {
    return `${label}最多 ${issue.maximum} 个字`;
  }
  if (issue.code === "too_small") {
    return issue.minimum !== null && issue.minimum > 1
      ? `${label}至少 ${issue.minimum} 个字`
      : `${label}必填`;
  }
  // Zod 4 里字符串格式错误是 invalid_format；4 之前叫 invalid_string。
  if (issue.code === "invalid_format" || issue.code === "invalid_string") {
    return `${label}格式不对`;
  }
  if (issue.code === "invalid_type") return `${label}格式不对`;
  return `${label}填写不合规`;
}
