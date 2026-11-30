// LiteParse-inspired on-device document parser with full Unicode NFC support
// for Kannada (ಕನ್ನಡ), Devanagari (देवनागरी), and Latin scripts.
// Handles TXT, MD, Code, JSON, CSV, HTML, DOCX, XLSX, and PDF locally on Android, iOS, and Desktop.

export type DetectedScript = 'Kannada' | 'Devanagari' | 'Latin' | 'Multilingual';

export interface LiteParseResult {
  text: string;
  scripts: DetectedScript[];
  format: string;
  pageCount: number;
  warnings: string[];
}

export function detectScripts(text: string): DetectedScript[] {
  const hasKannada = /[\u0C80-\u0CFF]/.test(text);
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);

  const found: DetectedScript[] = [];
  if (hasKannada) found.push('Kannada');
  if (hasDevanagari) found.push('Devanagari');
  if (hasLatin) found.push('Latin');

  if (found.length > 1) return [...found, 'Multilingual'];
  return found.length ? found : ['Latin'];
}

export function normalizeUnicodeText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .normalize('NFC');
}

function decodeXmlEntities(xmlText: string): string {
  const safeFromCodePoint = (code: number): string =>
    Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  return xmlText
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)));
}

// Lightweight ZIP reader using native DecompressionStream('deflate-raw') — works on iOS Safari & Android Chrome offline
async function extractZipEntries(
  buffer: ArrayBuffer,
  targetFilter: (name: string) => boolean,
): Promise<Map<string, string>> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const entries = new Map<string, string>();
  const decoder = new TextDecoder('utf-8', {fatal: false});

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Not a valid ZIP/Office archive.');
  }

  const cdEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  for (let i = 0; i < cdEntries; i++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!targetFilter(name)) continue;
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      continue;
    }

    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      entries.set(name, decoder.decode(compressed));
    } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      try {
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        const [decompressed] = await Promise.all([
          new Response(ds.readable).arrayBuffer(),
          writer.write(compressed).then(() => writer.close()),
        ]);
        entries.set(name, decoder.decode(decompressed));
      } catch {
        // Skip corrupt entry
      }
    }
  }

  return entries;
}

async function parsePptx(buffer: ArrayBuffer): Promise<string> {
  const entries = await extractZipEntries(
    buffer,
    (name) =>
      /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name),
  );

  const slideIndex = (name: string): number => {
    const m = name.match(/(slide|notesSlide)(\d+)\.xml$/i);
    return m ? Number(m[2]) : Number.MAX_SAFE_INTEGER;
  };
  const slideNames = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => slideIndex(a) - slideIndex(b));
  if (!slideNames.length) throw new Error('PPTX slide XML not found.');

  // Extract visible text runs (<a:t>) per paragraph so slide order and
  // line breaks are preserved for Kannada/Devanagari/Latin content.
  const slideText = (xml: string): string => {
    const paragraphs = xml.split(/<\/a:p>/i);
    const lines: string[] = [];
    for (const p of paragraphs) {
      const runs = p.match(/<a:t>([\s\S]*?)<\/a:t>/g) || [];
      const line = runs
        .map((r) => decodeXmlEntities(r.replace(/<\/?a:t>/g, '')))
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (line) lines.push(line);
    }
    return lines.join('\n');
  };

  const sections: string[] = [];
  slideNames.forEach((name) => {
    const slideNo = slideIndex(name);
    const body = slideText(entries.get(name) || '');
    const note = entries.get(`ppt/notesSlides/notesSlide${slideNo}.xml`);
    const noteBody = note ? slideText(note) : '';
    let section = `## Slide ${slideNo}\n${body || '(no text)'}`;
    if (noteBody) section += `\n\nNotes: ${noteBody}`;
    sections.push(section);
  });
  return normalizeUnicodeText(sections.join('\n\n')).trim();
}

/** Converts a single <w:tbl>…</w:tbl> block into a Markdown pipe table. */
function docxTableToMarkdown(tableXml: string): string {
  const rowMatches = tableXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
  const rows: string[][] = rowMatches.map((rowXml) => {
    const cellMatches = rowXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];
    return cellMatches.map((cellXml) =>
      normalizeUnicodeText(
        decodeXmlEntities(cellXml.replace(/<[^>]+>/g, ' ')),
      )
        .replace(/\s+/g, ' ')
        .trim(),
    );
  });
  const nonEmpty = rows.filter((r) => r.some((c) => c));
  if (!nonEmpty.length) return '';
  const width = Math.max(...nonEmpty.map((r) => r.length));
  const pad = (r: string[]) => {
    const cells = [...r];
    while (cells.length < width) cells.push('');
    return `| ${cells.join(' | ')} |`;
  };
  const lines = [pad(nonEmpty[0]), `| ${Array(width).fill('---').join(' | ')} |`];
  for (const r of nonEmpty.slice(1)) lines.push(pad(r));
  return lines.join('\n');
}

async function parseDocx(buffer: ArrayBuffer): Promise<string> {
  const entries = await extractZipEntries(
    buffer,
    (name) =>
      name === 'word/document.xml' ||
      /^word\/(header|footer|footnotes|endnotes)\d*\.xml$/i.test(name),
  );
  const docXml = entries.get('word/document.xml');
  if (!docXml) throw new Error('DOCX document.xml not found.');

  // Convert <w:tbl> blocks to Markdown pipe tables before the generic
  // paragraph flattening removes the cell boundaries.
  const tables: string[] = [];
  const docWithoutTables = docXml.replace(/<w:tbl\b[\s\S]*?<\/w:tbl>/g, (tbl) => {
    const md = docxTableToMarkdown(tbl);
    if (md) tables.push(md);
    return '\n';
  });

  // Include headers and footers in document order: headers, body, footers.
  const orderedParts: string[] = [];
  const headerNames = [...entries.keys()]
    .filter((k) => /^word\/header\d*\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
  const footerNames = [...entries.keys()]
    .filter((k) => /^word\/footer\d*\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
  const footnoteNames = [...entries.keys()]
    .filter((k) => /^word\/(footnotes|endnotes)\d*\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
  for (const name of headerNames) orderedParts.push(entries.get(name) || '');
  orderedParts.push(docWithoutTables);
  for (const name of footerNames) orderedParts.push(entries.get(name) || '');

  // Preserve paragraph and table cell layout while keeping Kannada & Devanagari Unicode intact
  const withStructure = orderedParts
    .join('\n')
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:tc>/g, ' | ')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');

  const bodyText = normalizeUnicodeText(decodeXmlEntities(withStructure))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Append footnotes/endnotes so referenced notes are not lost.
  const noteParts: string[] = [];
  for (const name of footnoteNames) {
    const xml = entries.get(name) || '';
    const noteText = normalizeUnicodeText(
      decodeXmlEntities(xml.replace(/<[^>]+>/g, ' ')),
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (noteText) {
      noteParts.push(`## ${name.includes('endnotes') ? 'Endnotes' : 'Footnotes'}\n${noteText}`);
    }
  }

  return normalizeUnicodeText(
    [bodyText, ...tables.map((t) => `\n${t}`), ...noteParts].filter(Boolean).join('\n\n'),
  ).trim();
}

async function parseXlsx(buffer: ArrayBuffer): Promise<string> {
  const entries = await extractZipEntries(
    buffer,
    (name) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  );

  const sharedStrings: string[] = [];
  const ssXml = entries.get('xl/sharedStrings.xml');
  if (ssXml) {
    const siMatches = ssXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      const text = decodeXmlEntities(si.replace(/<[^>]+>/g, ''));
      sharedStrings.push(normalizeUnicodeText(text).trim());
    }
  }

  // Sort numerically by sheet index — lexicographic order would place
  // sheet10.xml before sheet2.xml.
  const sheetIndex = (name: string): number => {
    const m = name.match(/sheet(\d+)\.xml$/i);
    return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
  };
  const sheetNames = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => sheetIndex(a) - sheetIndex(b));

  const sections: string[] = [];
  for (const sheetName of sheetNames) {
    const xml = entries.get(sheetName) || '';
    const rows: string[] = [];
    const rowMatches = xml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];

    for (const rowXml of rowMatches) {
      const cells: string[] = [];
      const cellMatches = rowXml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
      for (const cellXml of cellMatches) {
        const isShared = /\bt="s"/.test(cellXml);
        const isInline = /\bt="inlineStr"/.test(cellXml);
        if (isInline) {
          const val = decodeXmlEntities(cellXml.replace(/<[^>]+>/g, '')).trim();
          if (val) cells.push(val);
        } else {
          const vMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/);
          if (vMatch) {
            const rawVal = vMatch[1].trim();
            if (isShared) {
              const idx = Number(rawVal);
              if (Number.isInteger(idx) && sharedStrings[idx] !== undefined) {
                cells.push(sharedStrings[idx]);
              }
            } else {
              cells.push(decodeXmlEntities(rawVal));
            }
          }
        }
      }
      if (cells.length) rows.push(cells.join(' | '));
    }

    if (rows.length) {
      sections.push(`## ${sheetName.replace('xl/worksheets/', '').replace('.xml', '')}\n${rows.join('\n')}`);
    }
  }

  return normalizeUnicodeText(sections.join('\n\n')).trim();
}

function decodePdfUtf16BeHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  let out = '';
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const code = parseInt(clean.slice(i, i + 4), 16);
    if (code === 0xfeff) continue;
    if (code >= 0x20 || code === 0x0a || code === 0x09) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

async function parsePdfLite(buffer: ArrayBuffer): Promise<{text: string; warnings: string[]}> {
  const warnings: string[] = [];
  const bytes = new Uint8Array(buffer);

  // Attempt dynamic pdf.js extraction if online for highest fidelity on Kannada/Devanagari CMap PDFs
  try {
    const pdfjsUrl: string = 'https://esm.run/pdfjs-dist@4.8.69/build/pdf.mjs';
    const pdfjs = (await import(/* @vite-ignore */ pdfjsUrl)) as {
      GlobalWorkerOptions: {workerSrc: string};
      getDocument: (src: {data: Uint8Array; useWorkerFetch?: boolean}) => {
        promise: Promise<{
          numPages: number;
          getPage: (n: number) => Promise<{
            getTextContent: () => Promise<{items: Array<{str?: string; hasEOL?: boolean}>}>;
          }>;
        }>;
      };
    };
    pdfjs.GlobalWorkerOptions.workerSrc =
      'https://esm.run/pdfjs-dist@4.8.69/build/pdf.worker.mjs';
    const doc = await pdfjs.getDocument({data: bytes}).promise;
    const pages: string[] = [];
    const maxPages = Math.min(doc.numPages, 60);
    for (let p = 1; p <= maxPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      let pageText = '';
      for (const item of tc.items) {
        if (typeof item.str === 'string') {
          pageText += item.str + (item.hasEOL ? '\n' : ' ');
        }
      }
      if (pageText.trim()) {
        pages.push(`[Page ${p}]\n${pageText.trim()}`);
      }
    }
    if (pages.length) {
      return {text: normalizeUnicodeText(pages.join('\n\n')), warnings};
    }
  } catch {
    warnings.push('Used offline LiteParse PDF stream extractor (connect online once for complex CMap fonts).');
  }

  // Offline fallback: decompress content streams, apply ToUnicode CMaps,
  // and walk text-positioning operators so multi-column PDFs parse cleanly.
  const latin1 = new TextDecoder('latin1').decode(bytes);

  // Extract and inflate stream objects (FlateDecode) — try zlib then raw deflate.
  const streams: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let sm: RegExpExecArray | null;
  const inflate = async (data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer> | null> => {
    if (typeof DecompressionStream === 'undefined') return null;
    for (const fmt of ['deflate', 'deflate-raw'] as const) {
      try {
        const ds = new DecompressionStream(fmt);
        const writer = ds.writable.getWriter();
        const [out] = await Promise.all([
          new Response(ds.readable).arrayBuffer(),
          writer.write(data).then(() => writer.close()),
        ]);
        return new Uint8Array(out);
      } catch {
        // try next format
      }
    }
    return null;
  };
  const streamMatches: {raw: Uint8Array<ArrayBuffer>; inflated: Uint8Array<ArrayBuffer> | null}[] = [];
  while ((sm = streamRe.exec(latin1)) !== null) {
    // latin1-decoded chars map 1:1 back to the original stream bytes.
    const raw = Uint8Array.from(sm[1], (c) => c.charCodeAt(0) & 0xff);
    streamMatches.push({raw, inflated: await inflate(raw)});
  }
  const decoder = new TextDecoder('latin1');
  for (const s of streamMatches) {
    streams.push(decoder.decode(s.inflated ?? s.raw));
  }
  const contentText = streams.join('\n');

  // Parse ToUnicode CMaps (bfchar / bfrange) into a code→unicode map.
  const cmap = new Map<number, string>();
  for (const s of streams) {
    if (!s.includes('beginbf')) continue;
    const bfcharRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let cm: RegExpExecArray | null;
    while ((cm = bfcharRe.exec(s)) !== null) {
      const src = parseInt(cm[1], 16);
      const dstHex = cm[2];
      // Destination may be a UTF-16BE sequence.
      let dst = '';
      for (let i = 0; i + 3 < dstHex.length; i += 4) {
        dst += String.fromCharCode(parseInt(dstHex.slice(i, i + 4), 16));
      }
      if (dst) cmap.set(src, dst);
    }
    const bfrangeRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    while ((cm = bfrangeRe.exec(s)) !== null) {
      const lo = parseInt(cm[1], 16);
      const hi = parseInt(cm[2], 16);
      const dstStart = parseInt(cm[3], 16);
      for (let code = lo; code <= hi && code - lo < 256; code++) {
        cmap.set(code, String.fromCharCode(dstStart + (code - lo)));
      }
    }
  }

  const decodeHexByCmap = (hex: string): string => {
    const clean = hex.replace(/\s+/g, '');
    if (/^FEFF/i.test(clean)) return decodePdfUtf16BeHex(clean);
    if (!cmap.size) return '';
    // Codes are 1–4 hex digits; walk greedily.
    let out = '';
    for (let i = 0; i + 1 < clean.length; i += 4) {
      const code = parseInt(clean.slice(i, i + 4), 16);
      const mapped = cmap.get(code);
      if (mapped) out += mapped;
      else if (i + 2 <= clean.length) {
        const short = parseInt(clean.slice(i, i + 2), 16);
        const m2 = cmap.get(short);
        if (m2) {
          out += m2;
          i -= 2; // consumed only 2 hex digits
        }
      }
    }
    return out;
  };

  // Walk text operators in stream order: literal strings, hex strings,
  // Tj/TJ show text; Td/TD/Tm/T* move the text position → line breaks.
  const extracted: string[] = [];
  const opRe =
    /(\((?:\\.|[^()\\])*\))|(<[0-9A-Fa-f\s]+>)|(\bT[dD*]\b|\bTm\b)|(\bTJ?\b)/g;
  let pending = '';
  let om: RegExpExecArray | null;
  const flushPending = () => {
    const t = pending.replace(/\s+/g, ' ').trim();
    if (t) extracted.push(t);
    pending = '';
  };
  while ((om = opRe.exec(contentText)) !== null) {
    if (om[1]) {
      // Literal string — unescape \( \) \\ and octal escapes.
      const inner = om[1].slice(1, -1)
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
      pending += inner;
    } else if (om[2]) {
      const decoded = decodeHexByCmap(om[2].slice(1, -1));
      if (decoded) pending += decoded;
    } else if (om[3]) {
      // Text-positioning operator → new line.
      flushPending();
      extracted.push('\n');
    } else if (om[4] && /T[Jj]/.test(om[4]) === false) {
      // lone 'Tj'/'TJ' marker handled below via pending flush on next op
    }
    if (om[4] === 'Tj' || om[4] === 'TJ' || om[4] === "'" || om[4] === '"') {
      flushPending();
    }
  }
  flushPending();

  // Fallback for PDFs whose streams could not be inflated: scan the raw
  // latin1 view for UTF-16BE hex strings and literal Tj text.
  if (!extracted.join('').trim()) {
    const hexMatches = latin1.match(/<FEFF[0-9A-Fa-f\s]+>/g) || [];
    for (const hm of hexMatches) {
      const decoded = decodePdfUtf16BeHex(hm.slice(1, -1));
      if (decoded.trim()) extracted.push(decoded.trim());
    }
    const tjMatches = latin1.match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g) || [];
    for (const m of tjMatches) {
      const inner = m.replace(/\)\s*Tj$/, '').slice(1).replace(/\\([()\\])/g, '$1');
      if (inner.trim()) extracted.push(inner.trim());
    }
  }

  // Also scan raw UTF-8 Kannada/Devanagari text segments if embedded directly
  const utf8Raw = new TextDecoder('utf-8', {fatal: false}).decode(bytes);
  const indicRuns = utf8Raw.match(/[\u0900-\u097F\u0C80-\u0CFF][\u0900-\u097F\u0C80-\u0CFF\s0-9.,!?;:\-()]{4,}/g) || [];
  for (const run of indicRuns) {
    extracted.push(run.trim());
  }

  const text = normalizeUnicodeText(extracted.join('\n'))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) {
    throw new Error('Could not extract readable text from this PDF offline (it may be a scanned image).');
  }
  return {text, warnings};
}

export async function liteParseFile(file: File): Promise<LiteParseResult> {
  const name = file.name.toLowerCase();
  const warnings: string[] = [];

  if (name.endsWith('.docx')) {
    const text = await parseDocx(await file.arrayBuffer());
    return {
      text,
      scripts: detectScripts(text),
      format: 'DOCX (LiteParse)',
      pageCount: Math.max(1, Math.ceil(text.length / 2400)),
      warnings,
    };
  }

  if (name.endsWith('.pptx')) {
    const text = await parsePptx(await file.arrayBuffer());
    return {
      text,
      scripts: detectScripts(text),
      format: 'PPTX (LiteParse)',
      pageCount: Math.max(1, (text.match(/^## Slide /gm) || []).length),
      warnings,
    };
  }

  if (name.endsWith('.xlsx')) {
    const text = await parseXlsx(await file.arrayBuffer());
    return {
      text,
      scripts: detectScripts(text),
      format: 'XLSX (LiteParse)',
      pageCount: Math.max(1, (text.match(/^## /gm) || []).length),
      warnings,
    };
  }

  if (name.endsWith('.pdf')) {
    const {text, warnings: pdfWarnings} = await parsePdfLite(await file.arrayBuffer());
    return {
      text,
      scripts: detectScripts(text),
      format: 'PDF (LiteParse)',
      pageCount: Math.max(1, (text.match(/\[Page \d+\]/g) || []).length),
      warnings: pdfWarnings,
    };
  }

  // UTF-8 / UTF-16 aware plain text, Markdown, HTML, CSV, JSON, code
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let decoded = '';
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoded = new TextDecoder('utf-16le').decode(bytes);
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    decoded = new TextDecoder('utf-16be').decode(bytes);
  } else {
    decoded = new TextDecoder('utf-8', {fatal: false}).decode(bytes);
  }

  let text = normalizeUnicodeText(decoded);
  if (name.endsWith('.html') || name.endsWith('.htm')) {
    text = text
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    // Decode remaining HTML entities (&amp;, &lt;, &#39;, …) after tag stripping.
    text = decodeXmlEntities(text);
  }

  return {
    text,
    scripts: detectScripts(text),
    format: (name.split('.').pop() || 'text').toUpperCase(),
    pageCount: Math.max(1, Math.ceil(text.length / 2400)),
    warnings,
  };
}
