export interface ErrorReport {
  at: string;
  kind: 'screen' | 'javascript';
  fatal: boolean;
  name: string;
  message: string;
  stack: string;
}

/** Keep error details useful without retaining server URLs, request credentials or headers. */
export function redactErrorText(text: string): string {
  return text
    .replace(/https?:\/\/[^\s<>"')]+/gi, '[URL]')
    .replace(/\b(?:authorization|password|passwd|token|secret|salt|api[_-]?key)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:Bearer\s+|Basic\s+)?[^\s,;]+)/gi, '[credential]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]');
}

export function errorReport(error: unknown, kind: ErrorReport['kind'], fatal: boolean, at: string): ErrorReport {
  const value = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown error');
  return {
    at, kind, fatal,
    name: redactErrorText(value.name).slice(0, 120),
    message: redactErrorText(value.message).slice(0, 1200),
    stack: redactErrorText(value.stack ?? '').slice(0, 6000),
  };
}

export function readErrorReports(raw: string | null): ErrorReport[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is ErrorReport => entry && typeof entry === 'object'
      && typeof entry.at === 'string' && (entry.kind === 'screen' || entry.kind === 'javascript')
      && typeof entry.fatal === 'boolean' && typeof entry.name === 'string'
      && typeof entry.message === 'string' && typeof entry.stack === 'string').slice(-10);
  } catch { return []; }
}
