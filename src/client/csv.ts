/**
 * CSV loading for `dv.io.csv` and `FROM csv("…")` sources.
 */
import { canonicalizeVarName } from "./normalize";
import { parseFrontmatter } from "./parse";
import type { DataObject, Literal } from "./value";

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF); `#` lines are comments. */
export function parseCsv(content: string): DataObject[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (quoted) {
      if (ch === '"' && content[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && content[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const data = rows.filter(
    (r) => !(r.length === 1 && r[0] === "") && !(r[0] ?? "").startsWith("#"),
  );
  const [header, ...body] = data;
  if (!header) return [];
  const canonical = header.map(canonicalizeVarName);
  return body.map((cells) => {
    const result: DataObject = {};
    header.forEach((key, index) => {
      const raw = cells[index] ?? "";
      let value: Literal;
      if (raw === "") value = null;
      else if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(raw.trim())) value = Number(raw);
      else if (/^(true|false)$/i.test(raw.trim())) value = raw.trim().toLowerCase() === "true";
      else value = parseFrontmatter(raw);
      result[key] = value;
      result[canonical[index]!] = value;
    });
    return result;
  });
}
