import type {KnowledgeChunk, KnowledgeHit} from '../types';
import {liteParseFile} from './liteparse';

export const SUPPORTED_TEXT_EXT =
  /\.(txt|md|markdown|log|json|ya?ml|xml|html?|svg|css|scss|js|mjs|jsx|ts|tsx|py|java|kt|kts|swift|c|h|cpp|hpp|cs|rs|go|rb|php|sh|bash|bat|ps1|sql|csv|tsv|ini|toml|conf|cfg|env|gradle|properties|rtf|tex|rst|dart|lua|r|vue|svelte|scala|pl)$/i;

export const MAX_FILE_BYTES = 12 * 1024 * 1024; // 12 MB per file

export function isSupportedKnowledgeFile(name: string): boolean {
  return SUPPORTED_TEXT_EXT.test(name) || /\.(pdf|docx|xlsx)$/i.test(name);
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
    }
    const slice = clean.slice(start, end).trim();
    if (slice) chunks.push(slice);
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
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
    throw new Error('Skipped (exceeds 12 MB limit)');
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

export function formatKnowledgeEvidence(hits: KnowledgeHit[]): {
  context: string;
  refs: Array<{label: string; source: string}>;
} {
  const refs = hits.map((h, i) => ({
    label: `K${i + 1}`,
    source: h.source,
  }));
  const context = hits
    .map((h, i) => `[K${i + 1}] Source: ${h.source}\n${h.text.slice(0, 950)}`)
    .join('\n\n');
  return {context, refs};
}
