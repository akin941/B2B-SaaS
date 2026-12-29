// A minimal one-page PDF, written by hand so that the fixture needs no library. The bytes depend
// on the lines alone: no date, no producer, no random id.

/** Helvetica has these glyphs, but WinAnsiEncoding does not: they get codes of their own. */
const TURKISH: readonly (readonly [character: string, code: number, glyph: string])[] = [
  ['Ğ', 128, 'Gbreve'],
  ['ğ', 129, 'gbreve'],
  ['İ', 130, 'Idotaccent'],
  ['ı', 131, 'dotlessi'],
  ['Ş', 132, 'Scedilla'],
  ['ş', 133, 'scedilla'],
];
const CODES = new Map(TURKISH.map(([character, code]) => [character, code]));

/** One byte per character, as a PDF literal string. */
function literal(line: string): string {
  const bytes = Array.from(line, (character) => {
    const own = CODES.get(character);
    if (own !== undefined) return String.fromCharCode(own);
    const code = character.charCodeAt(0);
    // Printable ASCII, and the part of Latin-1 that WinAnsiEncoding shares.
    if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff)) return character;
    throw new Error(`No PDF code for U+${code.toString(16).padStart(4, '0')}`);
  });
  return `(${bytes.join('').replace(/[\\()]/g, '\\$&')})`;
}

export function minimalPdf(lines: readonly string[]): Uint8Array {
  const content = [
    'BT',
    '/F1 11 Tf',
    '14 TL',
    '56 780 Td',
    ...lines.map((line) => `${literal(line)} Tj T*`),
    'ET',
  ].join('\n');
  const differences = TURKISH.map(([, code, glyph]) => `${String(code)} /${glyph}`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
      '/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding ' +
      `<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [${differences}] >> >>`,
    `<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`,
  ];

  // Every character is one byte, so string lengths are byte offsets. The comment of high bytes
  // says that the file is binary.
  let pdf = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${String(index + 1)} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = String(objects.length + 1);
  // Each entry is exactly 20 bytes.
  const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`);
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${entries.join('')}`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
