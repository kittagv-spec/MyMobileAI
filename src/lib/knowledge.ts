import type {KnowledgeChunk, KnowledgeHit} from '../types';
import {liteParseFile} from './liteparse';

export const SUPPORTED_TEXT_EXT =
  /\.(txt|md|markdown|log|json|ya?ml|xml|html?|css|scss|js|mjs|jsx|ts|tsx|py|java|kt|kts|swift|c|h|cpp|hpp|rs|go|rb|php|sh|bash|sql|csv|tsv|ini|toml|gradle|properties)$/i;

export const MAX_FILE_BYTES = 12 * 1024 * 1024; // 12 MB per file

export function isSupportedKnowledgeFile(name: string): boolean {
  return SUPPORTED_TEXT_EXT.test(name) || /\.(pdf|docx|xlsx|pptx)$/i.test(name);
}

// A chunk boundary must never land between an Indic base consonant and its
// combining marks (virama, vowel signs, nukta) â€” that would split a syllable
// cluster mid-grapheme and degrade retrieval/embedding quality.
const INDIC_MARK_RE = /[\u0900-\u097F\u0C80-\u0CFF]/;
const COMBINING_MARK_RE = /[\u093C-\u094D\u0951-\u0954\u0962-\u0963\u0CBC-\u0CBD\u0CBE-\u0CC4\u0CC6-\u0CC8\u0CCA-\u0CCD\u0CD5-\u0CD6]/;

function isSafeChunkBoundary(text: string, pos: number): boolean {
  if (pos <= 0 || pos >= text.length) return true;
  const before = text[pos - 1];
  const after = text[pos];
  // Never split immediately before a combining mark (e.g. virama, vowel sign).
  if (COMBINING_MARK_RE.test(after)) return false;
  // Never split between an Indic base char and a following combining mark.
  if (INDIC_MARK_RE.test(before) && COMBINING_MARK_RE.test(after)) return false;
  return true;
}

function nearestSafeBoundary(text: string, pos: number, minPos: number): number {
  // Walk backwards from pos to find a boundary that doesn't split an
  // Indic consonant cluster; give up at minPos and use pos anyway.
  for (let p = pos; p > minPos; p--) {
    if (isSafeChunkBoundary(text, p)) return p;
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
      end = nearestSafeBoundary(clean, end, start + maxChars * 0.4);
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

export interface ExtractTextResult {
  text: string;
  warnings: string[];
}

export async function extractTextFromFile(file: File): Promise<ExtractTextResult> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Skipped (exceeds 12 MB limit)');
  }
  if (!isSupportedKnowledgeFile(file.name)) {
    throw new Error('Unsupported file format.');
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const parsed = await liteParseFile(file);
      return {
        text: parsed.text,
        warnings: parsed.warnings || [],
      };
    } catch (err) {
      if (attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  return {text: '', warnings: []};
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'can', 'will', 'what', 'how',
  // Common Kannada & Hindi function words
  'à²®à²¤à³à²¤à³', 'à²…à²¥à²µà²¾', 'à²‡à²¦à³', 'à²…à²¦à³', 'à²’à²‚à²¦à³', 'à²†à²—à²¿à²¦à³†', 'à²‡à²¦à³†',
  'à¤”à¤°', 'à¤¯à¤¾', 'à¤¯à¤¹', 'à¤µà¤¹', 'à¤à¤•', 'à¤¹à¥ˆ', 'à¤¹à¥ˆà¤‚', 'à¤•à¥‹', 'à¤•à¥‡', 'à¤•à¤¾', 'à¤•à¥€', 'à¤®à¥‡à¤‚', 'à¤¸à¥‡', 'à¤ªà¤°',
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
  const chunkTokenMaps = new Map<string, Map<string, number>>();
  for (const c of chunks) {
    const tokens = tokenizeUnicode(c.text);
    const tfMap = new Map<string, number>();
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }
    chunkTokenMaps.set(c.id, tfMap);
  }
  for (const term of terms) {
    let count = 0;
    for (const c of chunks) {
      const tfMap = chunkTokenMaps.get(c.id);
      if (tfMap && tfMap.has(term)) count++;
    }
    df.set(term, count);
  }

  const N = chunks.length;
  const scored: KnowledgeHit[] = [];

  for (const chunk of chunks) {
    const lowerText = chunk.text.normalize('NFC').toLowerCase();
    const lowerSource = chunk.source.normalize('NFC').toLowerCase();
    const tfMap = chunkTokenMaps.get(chunk.id);
    let score = 0;

    for (const term of terms) {
      const docFreq = df.get(term) || 0;
      if (docFreq === 0) continue;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));

      // Token-based term frequency: count exact token occurrences, not substring matches.
      // This prevents "cat" from matching "category" or "scatter".
      const tf = tfMap?.get(term) || 0;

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

/**
 * Deterministic inventory of indexed knowledge documents.
 * Returns a Markdown listing built ONLY from real chunk metadata â€” the LLM
 * is never asked to invent a file list. Returns null when the query is not
 * an inventory/list/count request.
 */
export function answerKnowledgeInventoryQuestion(
  query: string,
  chunks: KnowledgeChunk[],
): string | null {
  const q = query.trim();
  if (!q || q.length > 220) return null;

  const asksInventory =
    /\b(inventory|catalogue|catalog)\b/i.test(q) ||
    (/\b(list|show|display|enumerate|what(?:'s| is| are)?|which|count|how many|find|get)\b/i.test(q) &&
      /\b(knowledge(?:\s*(?:base|index))?|kb|indexed|documents?|docs|files?|items?|sources?)\b/i.test(q) &&
      !/\b(summarize|explain|content of|about|inside|read)\b/i.test(q));

  if (!asksInventory) return null;

  const bySource = new Map<string, number>();
  for (const c of chunks) {
    bySource.set(c.source, (bySource.get(c.source) || 0) + 1);
  }
  let sources = [...bySource.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  // Optional extension filter (e.g., ".txt", "txt files", "pdf")
  const extMatch =
    q.match(/\.([a-z0-9]{2,8})\b/i) ||
    q.match(/\b(txt|md|markdown|pdf|docx|xlsx|pptx|json|csv|html)\s+(?:files?|docs?|documents?)\b/i);
  const extFilter = extMatch ? `.${extMatch[1].toLowerCase()}` : null;
  if (extFilter) {
    sources = sources.filter(([src]) => src.toLowerCase().endsWith(extFilter));
  }

  // Optional explicit folder/path qualifier after "in/from/under/inside [knowledge base|folder]"
  const scopeMatch = q.match(
    /\b(?:in|from|under|inside)\s+(?:the\s+|my\s+)?(?:knowledge\s*(?:base|index)\s+|kb\s+|folder\s+|directory\s+)?([a-z0-9._/-]+)\s*[?.!]*$/i,
  );
  const ignoreScopes = new Set(['knowledge', 'base', 'index', 'kb', 'it', 'there', 'here', 'folder', 'directory']);
  const folderFilter =
    scopeMatch && !ignoreScopes.has(scopeMatch[1].toLowerCase()) ? scopeMatch[1].toLowerCase() : null;
  if (folderFilter) {
    sources = sources.filter(([src]) => src.toLowerCase().includes(folderFilter));
  }

  if (bySource.size === 0) {
    return (
      'Your Knowledge index is currently **empty** ? no documents have been indexed yet.\n\n' +
      'Open the **Knowledge** tab and use **Add files** or **Add folder** to index documents.'
    );
  }

  if (sources.length === 0) {
    const filterDesc = [extFilter, folderFilter].filter(Boolean).join(' ');
    const available = [...bySource.keys()].sort().map((s) => `\`${s}\``).join(', ');
    return (
      `No indexed documents matched **${filterDesc}**.\n\n` +
      `Currently indexed (${bySource.size}): ${available}`
    );
  }

  const totalMatchingChunks = sources.reduce((sum, [, n]) => sum + n, 0);
  const lines = sources.map(([src, count]) => `- **${src}** ? ${count} chunk${count === 1 ? '' : 's'}`);
  return (
    `### Indexed Knowledge Base ? ${sources.length} document${sources.length === 1 ? '' : 's'} ` +
    `(${totalMatchingChunks} chunks total)\n\n${lines.join('\n')}`
  );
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
  // Manifest line: the model always sees which documents actually exist in the
  // index so it cannot hallucinate filenames during RAG answers.
  let manifest = '';
  if (allChunks && allChunks.length > 0) {
    const sources = [...new Set(allChunks.map((c) => c.source))].sort();
    manifest = `[Indexed Knowledge Documents: ${sources.join(', ')}]\n\n`;
  }
  const context =
    manifest +
    hits
      .map((h, i) => `[K${i + 1}] Source: ${h.source}\n${h.text.slice(0, 950)}`)
      .join('\n\n');
  return {context, refs};
}

