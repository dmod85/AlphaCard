function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** One ReviseItem <NameValueList>. A multi-valued specific emits every <Value>. */
export function nameValueListXml(s: { name: string; value: string; values?: string[] }): string {
  const vals = s.values && s.values.length > 0 ? s.values.filter((v) => v.trim()) : [s.value];
  const valuesXml = vals.map((v) => `<Value>${escapeXml(v)}</Value>`).join('');
  return `<NameValueList><Name>${escapeXml(s.name)}</Name>${valuesXml}</NameValueList>`;
}
