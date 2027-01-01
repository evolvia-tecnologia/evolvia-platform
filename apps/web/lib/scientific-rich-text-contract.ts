// Candidate scientific persistence contract. No HTML, URLs or executable attributes.
export type ScientificTextRun = { text: string; bold?: true; italic?: true };
export type ScientificRichText = { version: 1; runs: ScientificTextRun[] };

// Limits are supplied by the caller; existing event-specific limits remain authoritative.
export function validateScientificRichText(input: unknown, maxText: number, maxRuns = 1000): { document: ScientificRichText; plainText: string } {
  if (!Number.isSafeInteger(maxText) || maxText < 0 || !Number.isSafeInteger(maxRuns) || maxRuns < 1) throw new Error('Invalid limits');
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  if (!record(input) || Object.keys(input).some(key => key !== 'version' && key !== 'runs') ||
      !Object.hasOwn(input, 'version') || !Object.hasOwn(input, 'runs') || input.version !== 1 || !Array.isArray(input.runs) || input.runs.length > maxRuns) throw new Error('Invalid scientific document');
  const runs: ScientificTextRun[] = [];
  let length = 0;
  let previousEndedWithCR = false;
  for (const run of input.runs) {
    if (!record(run) || Object.keys(run).some(key => !['text', 'bold', 'italic'].includes(key)) ||
        !Object.hasOwn(run, 'text') || typeof run.text !== 'string' || !run.text.length ||
        (Object.hasOwn(run, 'bold') && run.bold !== true) ||
        (Object.hasOwn(run, 'italic') && run.italic !== true) ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(run.text)) throw new Error('Invalid scientific run');
    // Count Unicode code points rather than UTF-16 code units.
    const text = (previousEndedWithCR ? run.text.replace(/^\n/, '') : run.text).replace(/\r\n|\r/g, '\n');
    previousEndedWithCR = run.text.endsWith('\r');
    // Reject malformed UTF-16, including surrogate pairs split across formatting runs.
    if (/[\uD800-\uDFFF]/u.test(text)) throw new Error('Invalid scientific Unicode');
    for (const _codePoint of text) {
      if (++length > maxText) throw new Error('Scientific text limit exceeded');
    }
    if (text.length) runs.push({ text, ...(Object.hasOwn(run, 'bold') && run.bold === true ? { bold: true as const } : {}), ...(Object.hasOwn(run, 'italic') && run.italic === true ? { italic: true as const } : {}) });
  }
  return { document: { version: 1, runs }, plainText: runs.map(run => run.text).join('') };
}

// Serialize only validated text and fixed formatting tags for editor hydration.
// Never interpolate raw text into HTML; mathematical comparisons remain intact.
export function scientificRichTextToEditorHtml(input: unknown, maxText: number, maxRuns = 1000): string {
  const { document } = validateScientificRichText(input, maxText, maxRuns);
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return '<p>' + document.runs.map(run => {
    let html = escape(run.text).replace(/\r\n|\r|\n/g, '<br>');
    if (Object.hasOwn(run, 'italic') && run.italic === true) html = '<i>' + html + '</i>';
    if (Object.hasOwn(run, 'bold') && run.bold === true) html = '<strong>' + html + '</strong>';
    return html;
  }).join('') + '</p>';
}
