/**
 * Shared CSV serialisation helpers — formula-injection mitigation +
 * RFC 4180 quoting + UTF-8 BOM + CRLF line endings.
 *
 * Mirrors the hardened pattern shipped for the Activity Log export
 * (see `pages/activity/index.tsx`). Once follow-up #71 promotes this
 * to a workspace package, both call sites should switch over.
 */

/**
 * Prefix any field that *starts* with a formula-trigger character with
 * a single quote so spreadsheet apps (Excel, Numbers, Google Sheets,
 * LibreOffice Calc) treat the cell as text rather than evaluating it.
 *
 * Trigger set covers `= + - @` plus the less-known tab and CR variants.
 */
export function neutralizeFormula(value: string): string {
  if (value.length === 0) return value;
  if (/^[\s]*[=+\-@\t\r]/.test(value)) return `'${value}`;
  return value;
}

/**
 * Convert any value into a safe CSV field: formula-neutralised, then
 * RFC 4180 quoted only when the content contains a quote, comma, CR
 * or LF. Embedded quotes are doubled.
 */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  const safe = neutralizeFormula(String(v));
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/**
 * Build a complete CSV body from a static header row and an array of
 * row arrays. Headers are emitted verbatim — callers MUST pass trusted
 * static literals (column names defined in code). Data fields are passed
 * through `csvField` for both formula neutralisation and RFC 4180
 * quoting. The result is prefixed with a UTF-8 BOM (so Excel detects
 * the encoding) and uses CRLF line endings (the RFC 4180 default).
 */
export function serializeCsv(headers: string[], rows: unknown[][]): string {
  const lines = [
    headers.join(","),
    ...rows.map((row) => row.map(csvField).join(",")),
  ];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/**
 * Trigger a browser download of a CSV blob with the given filename.
 */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
