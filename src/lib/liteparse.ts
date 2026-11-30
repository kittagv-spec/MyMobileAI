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

function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return fallback;
  }
  try {
    return String.fromCodePoint(cp);
  } catch {
    return fallback;
  }
}

export function decodeXmlEntities(xmlText: string): string {
  return xmlText
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex) => safeFromCodePoint(parseInt(hex, 16), full))
    .replace(/&#(\d+);/g, (full, dec) => safeFromCodePoint(parseInt(dec, 10), full))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

async function safeDecompressBytes(
  compressed: Uint8Array,
  format: 'deflate' | 'deflate-raw',
): Promise<ArrayBuffer> {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const readPromise = new Response(ds.readable).arrayBuffer();
  const writePromise = (async () => {
    try {
      await writer.write(new Uint8Array(compressed));
      await writer.close();
    } catch {
      try {
        await writer.abort();
      } catch {
        // Ignore abort errors on already-errored stream
      }
    }
  })();
  const [outBuf] = await Promise.all([readPromise, writePromise]);
  return outBuf;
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
        const decompressed = await safeDecompressBytes(compressed, 'deflate-raw');
        entries.set(name, decoder.decode(decompressed));
      } catch {
        // Skip corrupt entry
      }
    }
  }

  return entries;
}

function renderDocxTableAsMarkdown(tableXml: string): string {
  const rowMatches = tableXml.match(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g) || [];
  const rows: string[][] = [];
  for (const rowXml of rowMatches) {
    const cellMatches = rowXml.match(/<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g) || [];
    const cells = cellMatches.map((cellXml) =>
      normalizeUnicodeText(
        decodeXmlEntities(
          cellXml
            .replace(/<w:tab\b[^>]*\/>/g, ' ')
            .replace(/<w:br\b[^>]*\/>/g, ' ')
            .replace(/<\/w:p>/g, ' ')
            .replace(/<[^>]+>/g, ''),
        ),
      )
        .replace(/\|/g, '\\|')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    if (cells.some(Boolean)) rows.push(cells);
  }
  if (!rows.length) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => {
    const copy = r.slice();
    while (copy.length < colCount) copy.push('');
    return `| ${copy.join(' | ')} |`;
  };
  const header = pad(rows[0]);
  const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = rows.slice(1).map(pad);
  return `\n${[header, sep, ...body].join('\n')}\n`;
}

async function parseDocx(buffer: ArrayBuffer): Promise<string> {
  const entries = await extractZipEntries(
    buffer,
    (name) =>
      name === 'word/document.xml' ||
      name === 'word/footnotes.xml' ||
      name === 'word/endnotes.xml' ||
      /^word\/(header|footer)\d+\.xml$/i.test(name),
  );
  const docXml = entries.get('word/document.xml');
  if (!docXml) throw new Error('DOCX document.xml not found.');

  const partNum = (name: string) => {
    const m = name.match(/(\d+)\.xml$/i);
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
  };
  const headerXmls = [...entries.keys()]
    .filter((k) => /^word\/header\d+\.xml$/i.test(k))
    .sort((a, b) => partNum(a) - partNum(b))
    .map((k) => entries.get(k) || '');
  const footerXmls = [...entries.keys()]
    .filter((k) => /^word\/footer\d+\.xml$/i.test(k))
    .sort((a, b) => partNum(a) - partNum(b))
    .map((k) => entries.get(k) || '');
  const footnoteXml = entries.get('word/footnotes.xml') || '';
  const endnoteXml = entries.get('word/endnotes.xml') || '';

  const extractWordXml = (xml: string) => {
    // Convert <w:tbl> blocks to Markdown pipe tables before stripping general tags
    const placeholders: string[] = [];
    const withTableTokens = xml.replace(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g, (tbl) => {
      const md = renderDocxTableAsMarkdown(tbl);
      const token = `@@KITTA_TBL_${placeholders.length}@@`;
      placeholders.push(md);
      return `\n${token}\n`;
    });

    let text = normalizeUnicodeText(
      decodeXmlEntities(
        withTableTokens
          .replace(/<w:tab\b[^>]*\/>/g, '\t')
          .replace(/<w:br\b[^>]*\/>/g, '\n')
          .replace(/<\/w:p>/g, '\n')
          .replace(/<[^>]+>/g, ''),
      ),
    );

    for (let i = 0; i < placeholders.length; i++) {
      text = text.replace(`@@KITTA_TBL_${i}@@`, placeholders[i]);
    }

    return text
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  const parts = [...headerXmls, docXml, ...footerXmls].map(extractWordXml).filter(Boolean);
  const footnotesText = footnoteXml ? extractWordXml(footnoteXml) : '';
  const endnotesText = endnoteXml ? extractWordXml(endnoteXml) : '';
  if (footnotesText) parts.push(`## Footnotes\n${footnotesText}`);
  if (endnotesText) parts.push(`## Endnotes\n${endnotesText}`);

  // Preserve header, body, tables, footer, footnotes, and endnotes while keeping Kannada & Devanagari Unicode intact
  return parts.join('\n\n');
}

async function parsePptx(buffer: ArrayBuffer): Promise<string> {
  const entries = await extractZipEntries(
    buffer,
    (name) =>
      /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name),
  );

  const extractSlideNum = (name: string): number => {
    const m = name.match(/(\d+)\.xml$/i);
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
  };

  const extractPresentationXml = (xml: string): string => {
    const paragraphs = xml.match(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g) || [];
    const lines: string[] = [];
    for (const p of paragraphs) {
      const runs = p.match(/<a:t\b[^>]*>[\s\S]*?<\/a:t>/g) || [];
      if (!runs.length) continue;
      const line = normalizeUnicodeText(
        decodeXmlEntities(runs.map((r) => r.replace(/<[^>]+>/g, '')).join('')),
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (line) lines.push(line);
    }
    return lines.join('\n');
  };

  const slideNames = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => extractSlideNum(a) - extractSlideNum(b));

  const notesByNum = new Map<number, string>();
  for (const key of entries.keys()) {
    if (/^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(key)) {
      const num = extractSlideNum(key);
      const noteText = extractPresentationXml(entries.get(key) || '');
      if (noteText) notesByNum.set(num, noteText);
    }
  }

  const sections: string[] = [];
  for (const slideName of slideNames) {
    const slideNum = extractSlideNum(slideName);
    const body = extractPresentationXml(entries.get(slideName) || '');
    const notes = notesByNum.get(slideNum) || '';
    if (!body && !notes) continue;
    const block = [`## Slide ${slideNum}`];
    if (body) block.push(body);
    if (notes) block.push(`Notes:\n${notes}`);
    sections.push(block.join('\n'));
  }

  return normalizeUnicodeText(sections.join('\n\n')).trim();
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

  const extractSheetNum = (name: string): number => {
    const m = name.match(/sheet(\d+)\.xml$/i);
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
  };
  const sheetNames = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => extractSheetNum(a) - extractSheetNum(b));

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

export function parsePdfToUnicodeCMap(streams: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const stream of streams) {
    if (!stream.includes('beginbfchar') && !stream.includes('beginbfrange')) continue;

    // Parse beginbfchar ... endbfchar pairs: <srcHex> <dstUnicodeHex>
    const bfcharBlocks = stream.match(/beginbfchar[\s\S]*?endbfchar/g) || [];
    for (const block of bfcharBlocks) {
      const pairRx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      let m: RegExpExecArray | null;
      while ((m = pairRx.exec(block)) !== null) {
        const src = m[1].toUpperCase();
        const dst = decodePdfUtf16BeHex(m[2].length === 2 ? `00${m[2]}` : m[2]);
        if (dst) map.set(src, dst);
      }
    }

    // Parse beginbfrange ... endbfrange ranges: <start> <end> <dstStart> or <start> <end> [<d1> <d2>...]
    const bfrangeBlocks = stream.match(/beginbfrange[\s\S]*?endbfrange/g) || [];
    for (const block of bfrangeBlocks) {
      const rangeRx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/g;
      let m: RegExpExecArray | null;
      while ((m = rangeRx.exec(block)) !== null) {
        const startCode = parseInt(m[1], 16);
        const endCode = parseInt(m[2], 16);
        const hexWidth = m[1].length;
        if (!Number.isInteger(startCode) || !Number.isInteger(endCode) || endCode < startCode) {
          continue;
        }
        const span = Math.min(endCode - startCode, 512);
        if (m[3]) {
          const dstBase = parseInt(m[3], 16);
          for (let offset = 0; offset <= span; offset++) {
            const srcKey = (startCode + offset).toString(16).toUpperCase().padStart(hexWidth, '0');
            const dstHex = (dstBase + offset).toString(16).padStart(4, '0');
            const decoded = decodePdfUtf16BeHex(dstHex);
            if (decoded) map.set(srcKey, decoded);
          }
        } else if (m[4]) {
          const arrHex = m[4].match(/<([0-9A-Fa-f]+)>/g) || [];
          for (let offset = 0; offset <= span && offset < arrHex.length; offset++) {
            const srcKey = (startCode + offset).toString(16).toUpperCase().padStart(hexWidth, '0');
            const rawDst = arrHex[offset].slice(1, -1);
            const decoded = decodePdfUtf16BeHex(rawDst.length === 2 ? `00${rawDst}` : rawDst);
            if (decoded) map.set(srcKey, decoded);
          }
        }
      }
    }
  }
  return map;
}

function decodePdfHexWithCMap(hex: string, cmap?: Map<string, string>): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';
  if (clean.startsWith('FEFF')) {
    return decodePdfUtf16BeHex(clean);
  }
  if (cmap && cmap.size > 0) {
    let out = '';
    let matched = false;
    // Try 4-hex-digit (2-byte CID) lookup first, falling back to 2-hex-digit lookup
    for (let i = 0; i < clean.length; ) {
      if (i + 4 <= clean.length) {
        const k4 = clean.slice(i, i + 4);
        const mapped4 = cmap.get(k4);
        if (mapped4 !== undefined) {
          out += mapped4;
          matched = true;
          i += 4;
          continue;
        }
      }
      if (i + 2 <= clean.length) {
        const k2 = clean.slice(i, i + 2);
        const mapped2 = cmap.get(k2);
        if (mapped2 !== undefined) {
          out += mapped2;
          matched = true;
          i += 2;
          continue;
        }
        const byteVal = parseInt(k2, 16);
        if (byteVal >= 0x20 && byteVal <= 0x7e) {
          out += String.fromCharCode(byteVal);
        }
        i += 2;
      } else {
        break;
      }
    }
    if (matched) return out;
  }
  return '';
}

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1');
}

function extractPdfOperatorsFromStream(
  content: string,
  extracted: string[],
  cmap?: Map<string, string>,
): void {
  // Scan ordered PDF text/positioning operators so Td/TD/Tm/T* preserve line breaks cleanly
  const opRx =
    /(?:<([0-9A-Fa-f\s]+)>\s*Tj|\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj|\[([\s\S]*?)\]\s*TJ|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(?:Td|TD)|(?:(?:-?\d+(?:\.\d+)?\s+){5}-?\d+(?:\.\d+)?)\s+Tm|\bT\*|\bET\b)/g;
  let currentLine = '';
  const flushLine = () => {
    const trimmed = currentLine.replace(/[ \t]+/g, ' ').trim();
    if (trimmed) extracted.push(trimmed);
    currentLine = '';
  };

  let m: RegExpExecArray | null;
  let foundOperator = false;
  while ((m = opRx.exec(content)) !== null) {
    foundOperator = true;
    const full = m[0];
    if (m[1] !== undefined) {
      const decoded = decodePdfHexWithCMap(m[1], cmap);
      if (decoded) currentLine += decoded;
    } else if (m[2] !== undefined) {
      currentLine += decodePdfLiteralString(m[2]);
    } else if (m[3] !== undefined) {
      const arr = m[3];
      const itemRx = /\(([^()\\]*(?:\\.[^()\\]*)*)\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g;
      let im: RegExpExecArray | null;
      while ((im = itemRx.exec(arr)) !== null) {
        if (im[1] !== undefined) {
          currentLine += decodePdfLiteralString(im[1]);
        } else if (im[2] !== undefined) {
          currentLine += decodePdfHexWithCMap(im[2], cmap);
        } else if (im[3] !== undefined) {
          const kern = parseFloat(im[3]);
          if (kern <= -140 && currentLine && !currentLine.endsWith(' ')) {
            currentLine += ' ';
          }
        }
      }
    } else if (m[5] !== undefined) {
      // Td / TD vertical shift -> emit newline if ty != 0
      const ty = parseFloat(m[5]);
      if (Math.abs(ty) > 0.5) {
        flushLine();
      } else if (currentLine && !currentLine.endsWith(' ')) {
        currentLine += ' ';
      }
    } else if (full.endsWith('Tm') || full === 'T*' || full === 'ET') {
      flushLine();
    }
  }
  flushLine();

  // Also capture standalone UTF-16BE <FEFF...> metadata/text strings if no text operators matched
  if (!foundOperator) {
    const hexMatches = content.match(/<FEFF[0-9A-Fa-f\s]+>/gi) || [];
    for (const hm of hexMatches) {
      const decoded = decodePdfUtf16BeHex(hm.slice(1, -1));
      if (decoded.trim()) extracted.push(decoded.trim());
    }
  }
}

async function inflatePdfStreams(bytes: Uint8Array): Promise<string[]> {
  if (typeof DecompressionStream === 'undefined') return [];
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const inflated: string[] = [];
  let pos = 0;
  let count = 0;

  while (pos < latin1.length && count < 80) {
    const streamIdx = latin1.indexOf('stream', pos);
    if (streamIdx < 0) break;
    let dataStart = streamIdx + 6;
    if (latin1[dataStart] === '\r' && latin1[dataStart + 1] === '\n') dataStart += 2;
    else if (latin1[dataStart] === '\n' || latin1[dataStart] === '\r') dataStart += 1;
    else {
      pos = dataStart;
      continue;
    }

    const endIdx = latin1.indexOf('endstream', dataStart);
    if (endIdx < 0) break;

    let dataEnd = endIdx;
    while (dataEnd > dataStart && (latin1[dataEnd - 1] === '\n' || latin1[dataEnd - 1] === '\r')) {
      dataEnd--;
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    pos = endIdx + 9;
    count++;

    if (slice.length > 4 && slice.length < 2 * 1024 * 1024) {
      for (const fmt of ['deflate', 'deflate-raw'] as const) {
        try {
          const outBuf = await safeDecompressBytes(slice, fmt);
          const decoded = new TextDecoder('latin1').decode(outBuf);
          if (/Tj|TJ|<FEFF|beginbfchar|beginbfrange/i.test(decoded)) {
            inflated.push(decoded);
            break;
          }
        } catch {
          // Try next format or skip non-flate stream
        }
      }
    }
  }

  return inflated;
}

async function parsePdfLite(buffer: ArrayBuffer): Promise<{text: string; warnings: string[]}> {
  const warnings: string[] = [];
  const bytes = new Uint8Array(buffer);

  // Attempt dynamic pdf.js extraction if online (disable cross-origin worker so WebView https://kitta.local/ never throws)
  try {
    const pdfjsUrl: string = 'https://esm.run/pdfjs-dist@4.8.69/build/pdf.mjs';
    const pdfjs = (await import(/* @vite-ignore */ pdfjsUrl)) as {
      GlobalWorkerOptions: {workerSrc: string};
      getDocument: (src: {
        data: Uint8Array;
        disableWorker?: boolean;
        useWorkerFetch?: boolean;
        isEvalSupported?: boolean;
      }) => {
        promise: Promise<{
          numPages: number;
          getPage: (n: number) => Promise<{
            getTextContent: () => Promise<{items: Array<{str?: string; hasEOL?: boolean}>}>;
          }>;
        }>;
      };
    };
    const isNativeHost =
      typeof window !== 'undefined' && window.location.hostname === 'kitta.local';
    if (!isNativeHost) {
      pdfjs.GlobalWorkerOptions.workerSrc =
        'https://esm.run/pdfjs-dist@4.8.69/build/pdf.worker.mjs';
    }
    const doc = await pdfjs.getDocument({
      data: bytes,
      disableWorker: isNativeHost,
      useWorkerFetch: false,
      isEvalSupported: false,
    }).promise;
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
    warnings.push('Used offline LiteParse PDF stream extractor.');
  }

  // Offline fallback: inflate compressed FlateDecode streams, build ToUnicode CMap, and scan operators & Indic Unicode
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const inflatedStreams = await inflatePdfStreams(bytes);
  const cmap = parsePdfToUnicodeCMap([latin1, ...inflatedStreams]);

  const extracted: string[] = [];
  extractPdfOperatorsFromStream(latin1, extracted, cmap);

  for (const s of inflatedStreams) {
    extractPdfOperatorsFromStream(s, extracted, cmap);
  }

  // Also scan raw UTF-8 Kannada/Devanagari text segments if embedded directly
  const utf8Raw = new TextDecoder('utf-8', {fatal: false}).decode(bytes);
  const indicRuns =
    utf8Raw.match(/[\u0900-\u097F\u0C80-\u0CFF][\u0900-\u097F\u0C80-\u0CFF\s0-9.,!?;:\-()]{4,}/g) ||
    [];
  for (const run of indicRuns) {
    extracted.push(run.trim());
  }

  const text = normalizeUnicodeText(extracted.join('\n')).trim();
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
      pageCount: Math.max(1, (text.match(/^## Slide \d+/gm) || []).length),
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
    text = decodeXmlEntities(
      text
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, '\n')
        .replace(/<[^>]+>/g, ' '),
    )
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else if (name.endsWith('.rtf')) {
    text = text
      .replace(/\\par[d]?/g, '\n')
      .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
      .replace(/\\[a-zA-Z]+-?\d*\s?/g, '')
      .replace(/[{}]/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  return {
    text,
    scripts: detectScripts(text),
    format: (name.split('.').pop() || 'text').toUpperCase(),
    pageCount: Math.max(1, Math.ceil(text.length / 2400)),
    warnings,
  };
}
