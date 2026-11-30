import type {KnowledgeChunk, KnowledgeHit} from '../types';
import {liteParseFile} from './liteparse';

export const SUPPORTED_TEXT_EXT =
  /\.(txt|md|markdown|log|json|ya?ml|xml|html?|svg|css|scss|js|mjs|jsx|ts|tsx|py|java|kt|kts|swift|c|h|cpp|hpp|cs|rs|go|rb|php|sh|bash|bat|ps1|sql|csv|tsv|ini|toml|conf|cfg|env|gradle|properties|rtf|tex|rst|dart|lua|r|vue|svelte|scala|pl)$/i;

export const MAX_FILE_BYTES = 16 * 1024 * 1024; // 16 MB per file

export function isSupportedKnowledgeFile(name: string): boolean {
  return SUPPORTED_TEXT_EXT.test(name) || /\.(pdf|docx|xlsx|pptx)$/i.test(name);
}

// Indic combining marks (Kannada, Devanagari, ZWJ/ZWNJ) and virama characters that must never be split from their base cluster
const INDIC_COMBINING_OR_JOINER =
  /[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963\u0C80-\u0C83\u0CBC\u0CBE-\u0CCD\u0CD5-\u0CD6\u0CE2-\u0CE3\u200C\u200D]/;
const INDIC_VIRAMA = /[\u094D\u0CCD]/;

function adjustIndicSafeBoundary(text: string, idx: number, minIdx: number): number {
  let pos = idx;
  // Walk backward if the next character is a combining mark/matra/virama/joiner,
  // or if the previous character is a virama (halant) linking into a conjunct consonant.
  while (
    pos > minIdx &&
    pos < text.length &&
    (INDIC_COMBINING_OR_JOINER.test(text[pos]) || INDIC_VIRAMA.test(text[pos - 1]))
  ) {
    pos--;
  }
  return pos;
}

export function splitIntoChunks(text: string, maxChars = 1600, overlap = 220): string[] {
  const clean = text.normalize('NFC').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + maxChars);
    if (end < clean.length) {
      const paraBreak = clean.lastIndexOf('\n\n', end);
      const lineBreak = clean.lastIndexOf('\n', end);
      const spaceBreak = clean.lastIndexOf(' ', end);
      if (paraBreak > start + maxChars * 0.55) end = paraBreak;
      else if (lineBreak > start + maxChars * 0.65) end = lineBreak;
      else if (spaceBreak > start + maxChars * 0.75) end = spaceBreak;
      else {
        const safeEnd = adjustIndicSafeBoundary(clean, end, start + 1);
        if (safeEnd > start) end = safeEnd;
      }
    }
    const slice = clean.slice(start, end).trim();
    if (slice) chunks.push(slice);
    if (end >= clean.length) break;
    let nextStart = Math.max(end - overlap, start + 1);
    if (nextStart < clean.length) {
      // Also advance nextStart past any orphaned Indic combining marks or virama conjunct tail
      while (
        nextStart < clean.length &&
        (INDIC_COMBINING_OR_JOINER.test(clean[nextStart]) ||
          (nextStart > 0 && INDIC_VIRAMA.test(clean[nextStart - 1])))
      ) {
        nextStart++;
      }
    }
    start = nextStart > start ? nextStart : end;
  }
  return chunks;
}

export function createChunksForDocument(sourcePath: string, text: string): KnowledgeChunk[] {
  const now = new Date().toISOString();
  return splitIntoChunks(text).map((chunkText, idx) => ({
    id: `${sourcePath}::${idx}`,
    source: sourcePath,
    page: idx + 1,
    text: chunkText,
    length: chunkText.length,
    indexedAt: now,
  }));
}

export async function extractTextFromFile(file: File): Promise<string> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Skipped (exceeds 16 MB limit)');
  }
  if (!isSupportedKnowledgeFile(file.name)) {
    throw new Error('Unsupported file format.');
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const parsed = await liteParseFile(file);
      return parsed.text;
    } catch (err) {
      if (attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  return '';
}

export interface IndexedDocumentSummary {
  source: string;
  chunkCount: number;
}

export function getIndexedDocumentSummary(chunks: KnowledgeChunk[]): IndexedDocumentSummary[] {
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    if (!chunk?.source) continue;
    counts.set(chunk.source, (counts.get(chunk.source) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([source, chunkCount]) => ({source, chunkCount}));
}

const INVENTORY_VERB_RX =
  /\b(list|show|display|what|which|count|how many|enumerate|tell me|give me|view|see|check|all)\b/i;
const INVENTORY_TARGET_RX =
  /\b(knowledge\s*base|knowledge\s*index|local\s*index|indexed\s*(files?|documents?|items?|sources?|docs?)|kb\b|local\s*knowledge)\b/i;
const INVENTORY_ITEM_NOUN_RX =
  /\b(files?|documents?|docs?|items?|sources?|entries|contents?|inventory|records?)\b/i;

/**
 * Deterministically answers queries asking to list/count/show the documents currently
 * indexed in the local Knowledge Base in 0 ms (zero LLM hallucination).
 */
export function answerKnowledgeInventoryQuestion(
  query: string,
  chunks: KnowledgeChunk[],
  options?: {docsEnabled?: boolean; indexError?: string | null},
): string | null {
  const q = String(query || '').normalize('NFC').trim();
  if (!q) return null;

  const matchesEnglish =
    INVENTORY_TARGET_RX.test(q) &&
    (INVENTORY_VERB_RX.test(q) || INVENTORY_ITEM_NOUN_RX.test(q));
  const matchesIndic =
    /(ಜ್ಞಾನ\s*ಕೋಶ|ದಾಖಲೆಗಳ\s*ಪಟ್ಟಿ|ज्ञान\s*कोश|दस्तावेज़ों\s*की\s*सूची)/.test(q);

  if (!matchesEnglish && !matchesIndic) return null;

  if (options?.indexError) {
    return `Unable to list the Knowledge Base right now: ${options.indexError}`;
  }

  const summary = getIndexedDocumentSummary(chunks);
  if (summary.length === 0) {
    return (
      '### Local Knowledge Base Inventory\n\n' +
      'Your local Knowledge Base is currently **empty** (0 indexed documents, 0 chunks).\n\n' +
      'Open the **Knowledge** tab to add files or index a folder with LiteParse, then toggle **Knowledge** ON in Chat.'
    );
  }

  const lines = summary.map(
    (doc, idx) =>
      `${idx + 1}. \`${doc.source}\` — ${doc.chunkCount} ${doc.chunkCount === 1 ? 'chunk' : 'chunks'}`,
  );
  const toggleNote =
    options?.docsEnabled === false
      ? '\n\n_Note: **Knowledge** retrieval is currently toggled **OFF** in Chat. Enable it to ground normal questions in these documents._'
      : '';

  return (
    `### Local Knowledge Base Inventory\n\n` +
    `Found **${summary.length}** indexed ${summary.length === 1 ? 'document' : 'documents'} (**${chunks.length}** total chunks):\n\n` +
    lines.join('\n') +
    toggleNote
  );
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'can', 'will', 'what', 'how',
  // Common Kannada & Hindi function words
  'ಮತ್ತು', 'ಅಥವಾ', 'ಇದು', 'ಅದು', 'ಒಂದು', 'ಆಗಿದೆ', 'ಇದೆ',
  'और', 'या', 'यह', 'वह', 'एक', 'है', 'हैं', 'को', 'के', 'का', 'की', 'में', 'से', 'पर',
]);

// Full Unicode Indic-aware tokenizer preserving Kannada (U+0C80-0CFF), Devanagari (U+0900-097F), and Latin
export function tokenizeUnicode(text: string): string[] {
  const normalized = String(text || '').normalize('NFC').toLowerCase();
  const matches = normalized.match(/[\p{L}\p{M}\p{N}_]+/gu) || [];
  return matches.filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

// BM25-inspired length-normalized local retriever supporting Kannada, Devanagari, and Latin scripts
export function searchKnowledgeIndex(
  chunks: KnowledgeChunk[],
  query: string,
  limit = 5,
): KnowledgeHit[] {
  const cleanQuery = query.normalize('NFC').trim().toLowerCase();
  const terms = [...new Set(tokenizeUnicode(cleanQuery))];
  if (!terms.length || !chunks.length) return [];

  const avgLen =
    chunks.reduce((sum, c) => sum + Math.max(1, c.length), 0) / Math.max(1, chunks.length);
  const k1 = 1.4;
  const b = 0.65;

  const df = new Map<string, number>();
  for (const term of terms) {
    let count = 0;
    for (const c of chunks) {
      const lt = c.text.normalize('NFC').toLowerCase();
      const ls = c.source.normalize('NFC').toLowerCase();
      if (lt.includes(term) || ls.includes(term)) {
        count++;
      }
    }
    df.set(term, count);
  }

  const N = chunks.length;
  const scored: KnowledgeHit[] = [];

  for (const chunk of chunks) {
    const lowerText = chunk.text.normalize('NFC').toLowerCase();
    const lowerSource = chunk.source.normalize('NFC').toLowerCase();
    let score = 0;

    for (const term of terms) {
      const docFreq = df.get(term) || 0;
      if (docFreq === 0) continue;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));

      let tf = 0;
      let idx = lowerText.indexOf(term);
      while (idx !== -1 && tf < 20) {
        tf++;
        idx = lowerText.indexOf(term, idx + term.length);
      }

      if (tf > 0) {
        const norm = 1 - b + b * (chunk.length / Math.max(1, avgLen));
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * norm));
      }

      if (lowerSource.includes(term)) {
        score += idf * 1.5;
      }
    }

    if (cleanQuery.length >= 3 && lowerText.includes(cleanQuery)) {
      score += 3.5;
    }

    if (score > 0) {
      scored.push({
        id: chunk.id,
        source: chunk.source,
        page: chunk.page,
        text: chunk.text,
        score: Number(score.toFixed(2)),
      });
    }
  }

  return scored.sort((a, bHit) => bHit.score - a.score).slice(0, limit);
}

export function formatKnowledgeEvidence(
  hits: KnowledgeHit[],
  allChunks?: KnowledgeChunk[],
): {
  context: string;
  refs: Array<{label: string; source: string}>;
} {
  const refs = hits.map((h, i) => ({
    label: `K${i + 1}`,
    source: h.source,
  }));

  const uniqueSources = allChunks && allChunks.length > 0
    ? getIndexedDocumentSummary(allChunks).map((d) => d.source)
    : [...new Set(hits.map((h) => h.source))];
  const manifestLine =
    uniqueSources.length > 0
      ? `[Indexed Knowledge Documents: ${uniqueSources.slice(0, 40).join(', ')}${
          uniqueSources.length > 40 ? `, +${uniqueSources.length - 40} more` : ''
        }]`
      : '';

  const hitBlocks = hits
    .map((h, i) => `[K${i + 1}] Source: ${h.source}\n${h.text.slice(0, 950)}`)
    .join('\n\n');

  const context = [manifestLine, hitBlocks].filter(Boolean).join('\n\n');
  return {context, refs};
}
