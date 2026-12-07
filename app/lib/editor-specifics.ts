/** Listing-details editor specifics: parse GetItem XML and build a Save payload. */

export const SPECIFICS_REFRESH_TTL_MS = 60 * 60 * 1000; // 1 hour, same as /api/ebay/listing-details

export type EditorSpec = {
  name: string;
  value: string;
  /** All values of a multi-valued specific (value is the first). */
  values?: string[];
};

export function needsSpecificsRefresh(
  statsUpdatedAt: string | null | undefined,
  now = Date.now()
): boolean {
  if (!statsUpdatedAt) return true;
  return now - new Date(statsUpdatedAt).getTime() > SPECIFICS_REFRESH_TTL_MS;
}

function decodeXml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** Every <Value> in a NameValueList is kept. A single value has no `values` list. */
export function parseItemSpecificsXml(xml: string): EditorSpec[] {
  const specifics: EditorSpec[] = [];
  const specificsBlock = xml.match(/<ItemSpecifics>([\s\S]*?)<\/ItemSpecifics>/)?.[1] ?? xml;
  const nvRegex = /<NameValueList>([\s\S]*?)<\/NameValueList>/g;
  let m;
  while ((m = nvRegex.exec(specificsBlock)) !== null) {
    const block = m[1];
    const name = decodeXml((block.match(/<Name>([\s\S]*?)<\/Name>/)?.[1] || '').trim());
    const values: string[] = [];
    const vr = /<Value>([\s\S]*?)<\/Value>/g;
    let v;
    while ((v = vr.exec(block)) !== null) {
      const val = decodeXml(v[1].trim());
      if (val) values.push(val);
    }
    if (name && values.length > 0) {
      specifics.push(
        values.length > 1 ? { name, value: values[0], values } : { name, value: values[0] }
      );
    }
  }
  return specifics;
}

export function editorSpecValues(s: EditorSpec): string[] {
  const all = s.values && s.values.length > 0 ? s.values : [s.value];
  return all.map((v) => (v ?? '').trim()).filter(Boolean);
}

function toSaveSpec(name: string, values: string[]): EditorSpec | null {
  const vals = values.map((v) => (v ?? '').trim()).filter(Boolean);
  if (vals.length === 0) return null;
  return vals.length > 1 ? { name, value: vals[0], values: vals } : { name, value: vals[0] };
}

/** Display / compare value for one named specific. Multi-valued fields are joined with ", ". */
export function getSpecificValue(specifics: EditorSpec[], colName: string): string {
  const lower = colName.toLowerCase().trim();
  const matches = specifics.filter((s) => s.name.toLowerCase().trim() === lower);
  if (matches.length === 0) return '';
  return matches.flatMap(editorSpecValues).join(', ');
}

/**
 * Build the specifics list the editor Save posts to /api/ebay/revise-specifics.
 * Unedited multi-valued specifics keep every value. An edit of a multi-valued
 * field is split on commas so the cell can show and accept "Rookie, Insert".
 * Title/description keys are ignored. Single-value fields stay a single Value,
 * including when the edited text itself contains a comma.
 */
export function buildEditorSaveSpecifics(
  baseSpecs: EditorSpec[],
  edits: Record<string, string>
): EditorSpec[] {
  type Acc = { name: string; values: string[] };
  const byKey = new Map<string, Acc>();

  for (const s of baseSpecs) {
    const key = s.name.toLowerCase().trim();
    const existing = byKey.get(key);
    const vals = editorSpecValues(s);
    if (!existing) byKey.set(key, { name: s.name, values: [...vals] });
    else existing.values.push(...vals);
  }

  for (const [col, val] of Object.entries(edits)) {
    if (col === '__title__' || col === '__description__') continue;
    const key = col.toLowerCase().trim();
    const existing = byKey.get(key);
    const wasMulti = (existing?.values.length ?? 0) > 1;
    const values = wasMulti
      ? val.split(',').map((part) => part.trim()).filter(Boolean)
      : val.trim()
        ? [val.trim()]
        : [];
    byKey.set(key, { name: existing?.name ?? col, values });
  }

  const out: EditorSpec[] = [];
  Array.from(byKey.values()).forEach((acc) => {
    const spec = toSaveSpec(acc.name, acc.values);
    if (spec) out.push(spec);
  });
  return out;
}
