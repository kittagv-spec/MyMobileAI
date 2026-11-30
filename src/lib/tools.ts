import type {ChatMessage, ChatSession, GenerationSettings} from '../types';

export interface ParsedCommand {
  forceMode: 'web' | 'local' | null;
  cleanText: string;
}

export function sanitizeHttpUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseChatCommand(input: string): ParsedCommand {
  const trimmed = input.trim();
  if (/^\/web\b/i.test(trimmed)) {
    return {forceMode: 'web', cleanText: trimmed.replace(/^\/web\b\s*/i, '').trim()};
  }
  if (/^\/local\b/i.test(trimmed)) {
    return {forceMode: 'local', cleanText: trimmed.replace(/^\/local\b\s*/i, '').trim()};
  }
  return {forceMode: null, cleanText: trimmed};
}

export function normalizeIndicDigits(input: string): string {
  return input
    .replace(/[\u0CE6-\u0CEF]/g, (ch) => String(ch.charCodeAt(0) - 0x0ce6)) // Kannada ೦-೯
    .replace(/[\u0966-\u096F]/g, (ch) => String(ch.charCodeAt(0) - 0x0966)); // Devanagari ०-९
}

export function needsCurrentWebInfo(query: string): boolean {
  const s = query.toLowerCase();
  const patterns = [
    /\blatest\b/,
    /\btoday\b/,
    /\btonight\b/,
    /\byesterday\b/,
    /\btomorrow\b/,
    /\bthis (week|month|year)\b/,
    /\bbreaking\b/,
    /\bnews\b/,
    /\bwhat happened\b/,
    /\bwhat'?s happening\b/,
    /\bjust announced\b/,
    /\b(share|stock|bitcoin|btc|eth|gold) price\b/,
    /\b(nse|bse|nifty|banknifty|sensex|ticker|quote)\b/,
    /\bprice of\b/,
    /\bnav of\b/,
    /\bquarterly results?\b/,
    /\bearnings\b/,
    /\bipo\b/,
    /\bweather\b/,
    /\bforecast\b/,
    /\b202[5-9]\b/,
    /\bwho is the (current|new)\b/,
    /\bcurrent (price|ceo|president|prime minister|rate|status|score)\b/,
    /\b(verify|fact.?check|check online|search the web|look up)\b/,
    // Kannada & Devanagari current-info cues
    /ಇಂದಿನ|ಸುದ್ದಿ|ಹವಾಮಾನ|ಬೆಲೆ|ಇತ್ತೀಚಿನ/,
    /आज के|ताज़ा|समाचार|मौसम|कीमत|भाव/,
  ];
  return patterns.some((rx) => rx.test(s));
}

export function looksLikeMarketQuery(query: string): boolean {
  return /\b(share price|stock price|stock|stocks|share|shares|nifty|banknifty|sensex|nse|bse|equity|equities|market cap|ticker|ipo|dividend|etf|mutual fund|nav|forex|bitcoin|btc|eth|crypto|price of|quote|trading at)\b/i.test(
    query,
  );
}

export function extractMarketEntity(query: string): string {
  return String(query || '')
    .replace(
      /\b(what|is|are|the|current|today|todays|today's|live|latest|share|shares|stock|stocks|price|prices|value|rate|quote|trading|at|of|in|on|for|from|check|find|show|get|give|tell|me|please|now|currently|indian|india|company|ltd|limited|nse|bse|also|how|much|about)\b/gi,
      ' ',
    )
    .replace(/[?.,!:;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function enrichMarketFollowUpQuery(query: string, history: ChatMessage[]): string {
  if (!looksLikeMarketQuery(query)) return query;
  if (extractMarketEntity(query)) return query;

  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role !== 'user') continue;
    const prevEntity = extractMarketEntity(m.content);
    if (prevEntity && prevEntity.length <= 60) {
      return `${prevEntity} ${query}`.trim();
    }
  }
  return query;
}

export function answerLocalTimeQuestion(query: string): string | null {
  const q = query.trim().toLowerCase();
  if (q.length > 100) return null;

  const isKannada = /[\u0C80-\u0CFF]/.test(q);
  const isDevanagari = /[\u0900-\u097F]/.test(q);

  const asksTime =
    /^(what('?s| is)?\s+(the\s+)?(current\s+)?time|current time|time now|what time is it)\??$/.test(q) ||
    /^(ಈಗ\s*)?ಸಮಯ(\s*ಎಷ್ಟು)?\??$/.test(q) ||
    /^(अभी\s*)?(क्या\s*)?समय(\s*(क्या\s*)?है)?\??$/.test(q);
  const asksDate =
    /^(what('?s| is)?\s+(today'?s?\s+|the\s+)?(current\s+)?date|today'?s date|what day is (it|today))\??$/.test(q) ||
    /^(ಇಂದಿನ\s*)?ದಿನಾಂಕ(\s*ಏನು)?\??$/.test(q) ||
    /^(आज\s*की\s*)?तारीख(\s*क्या\s*है)?\??$/.test(q);
  const asksBoth =
    /^(date and time|time and date|current date and time)\??$/.test(q) ||
    /(ದಿನಾಂಕ.*ಸಮಯ|ಸಮಯ.*ದಿನಾಂಕ)/.test(q) ||
    /(तारीख.*समय|समय.*तारीख)/.test(q);

  if (!asksTime && !asksDate && !asksBoth) return null;

  const now = new Date();
  const locale = isKannada ? 'kn-IN' : isDevanagari ? 'hi-IN' : undefined;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local Time';
  const dateStr = now.toLocaleDateString(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const timeStr = now.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  if (isKannada) {
    if (asksTime) return `ಈಗಿನ ಸಮಯ: **${timeStr}** (${tz}).`;
    if (asksDate) return `ಇಂದಿನ ದಿನಾಂಕ: **${dateStr}** (${tz}).`;
    return `**${dateStr}** · **${timeStr}** (${tz}).`;
  }
  if (isDevanagari) {
    if (asksTime) return `अभी समय है: **${timeStr}** (${tz})।`;
    if (asksDate) return `आज की तारीख है: **${dateStr}** (${tz})।`;
    return `**${dateStr}** · **${timeStr}** (${tz})।`;
  }

  if (asksTime) return `It is **${timeStr}** (${tz}).`;
  if (asksDate) return `Today is **${dateStr}** (${tz}).`;
  return `**${dateStr}** · **${timeStr}** (${tz}).`;
}

// Safe recursive-descent arithmetic evaluator (supports English, Kannada ೦-೯, and Devanagari ०-९ digits)
export function answerSimpleMathQuestion(query: string): string | null {
  const cleaned = normalizeIndicDigits(query)
    .trim()
    .replace(/^(what\s+is|calculate|compute|solve|eval(uate)?)\s+/i, '')
    .replace(/[=?।]+$/g, '')
    .replace(/,/g, '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/\bof\b/gi, '*')
    .trim();

  if (!cleaned || cleaned.length > 120) return null;
  if (!/^[0-9+\-*/%^().\s]+$/.test(cleaned)) return null;
  if (!/[+\-*/%^]/.test(cleaned)) return null;

  // Handle percentage suffix like "12%" -> "(12/100)"
  const normalized = cleaned.replace(/(\d+(?:\.\d+)?)%/g, '($1/100)');
  const tokens = normalized.match(/\d+(?:\.\d+)?|[+\-*/^()]/g);
  if (!tokens || tokens.join('') !== normalized.replace(/\s+/g, '')) return null;

  let pos = 0;
  let depth = 0;

  function parsePrimary(): number {
    const tok = tokens![pos++];
    if (tok === '(') {
      if (++depth > 24) throw new Error('Nesting too deep');
      const val = parseExpr();
      if (tokens![pos++] !== ')') throw new Error('Mismatched parenthesis');
      depth--;
      return val;
    }
    const num = Number(tok);
    if (!Number.isFinite(num)) throw new Error('Invalid number');
    return num;
  }

  function parsePower(): number {
    const base = parsePrimary();
    if (tokens![pos] === '^') {
      if (++depth > 24) throw new Error('Nesting too deep');
      pos++;
      const exp = parseUnary(); // Right-associative: 2^3^2 = 512, 2^-3 = 0.125
      depth--;
      const res = Math.pow(base, exp);
      if (!Number.isFinite(res)) throw new Error('Overflow');
      return res;
    }
    return base;
  }

  function parseUnary(): number {
    if (tokens![pos] === '+') {
      if (++depth > 24) throw new Error('Nesting too deep');
      pos++;
      const val = parseUnary();
      depth--;
      return val;
    }
    if (tokens![pos] === '-') {
      if (++depth > 24) throw new Error('Nesting too deep');
      pos++;
      const val = -parseUnary(); // Unary minus binds looser than ^: -2^2 = -4
      depth--;
      return val;
    }
    return parsePower();
  }

  function parseTerm(): number {
    let val = parseUnary();
    while (tokens![pos] === '*' || tokens![pos] === '/') {
      const op = tokens![pos++];
      const rhs = parseUnary();
      if (op === '/') {
        if (rhs === 0) throw new Error('Division by zero');
        val /= rhs;
      } else {
        val *= rhs;
      }
    }
    return val;
  }

  function parseExpr(): number {
    let val = parseTerm();
    while (tokens![pos] === '+' || tokens![pos] === '-') {
      const op = tokens![pos++];
      const rhs = parseTerm();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }

  try {
    const result = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(result)) return null;
    const formatted = Number.isInteger(result)
      ? result.toLocaleString()
      : Number(result.toPrecision(12)).toString();
    return `\`${cleaned}\` = **${formatted}**`;
  } catch (err) {
    if (err instanceof Error && err.message === 'Division by zero') {
      return `Cannot evaluate \`${cleaned}\`: division by zero is undefined.`;
    }
    return null;
  }
}

export function estimateTokens(text: string): number {
  return Math.ceil(String(text || '').length / 3.2);
}

export function isGemmaModel(modelId: string | null): boolean {
  return /gemma/i.test(modelId || '');
}

export function isEnglishQuery(text: string): boolean {
  const sample = String(text || '').trim();
  if (!sample) return false;
  const hasLatin = /[A-Za-z]/.test(sample);
  const hasIndic = /[\u0900-\u097F\u0C80-\u0CFF]/.test(sample);
  const asksForIndic = /\b(kannada|hindi|marathi|sanskrit|devanagari|translate|transliterate)\b/i.test(sample);
  return hasLatin && !hasIndic && !asksForIndic;
}

/**
 * Detects severely corrupted WebGPU token soup (FP16 shader NaN/overflow mixing
 * unrelated scripts), single-character loops, multi-word repetition loops,
 * or unexpected non-English script drift on pure English queries.
 */
export function isCorruptedLlmOutput(
  text: string,
  options?: {expectedEnglish?: boolean},
): boolean {
  const sample = String(text || '').trim();
  if (sample.length < 20) return false;

  // Single-character runaway repetition (e.g. "aaaaaaaaaaaaaaa" or "............... ")
  if (/(.)\1{14,}/.test(sample)) return true;

  // Multi-word n-gram repetition loop (same 2-4 word phrase repeated 4+ times consecutively)
  if (/(\S+(?:\s+\S+){1,3})\s*(?:\1\s*){3,}/i.test(sample)) return true;

  // Single-word runaway repetition (same word repeated 6+ times consecutively)
  if (/(\b[\p{L}\p{M}]{2,}\b)(?:[\s,.;:!?]+\1){5,}/iu.test(sample)) return true;

  // Unexpected script drift: English query receiving substantial Indic script output
  if (options?.expectedEnglish) {
    const indicChars = (sample.match(/[\u0900-\u097F\u0C80-\u0CFF]/g) || []).length;
    if (indicChars >= 12) return true;
  }

  if (sample.length < 28) return false;

  const scriptFamilies = [
    /[\u0400-\u04FF]/, // Cyrillic
    /[\u4E00-\u9FFF]/, // CJK Han
    /[\u3040-\u30FF]/, // Hiragana/Katakana
    /[\u0600-\u06FF]/, // Arabic
    /[\u0E00-\u0E7F]/, // Thai
    /[\uAC00-\uD7AF]/, // Hangul
    /[\u0590-\u05FF]/, // Hebrew
  ];
  let unrelatedCount = 0;
  for (const rx of scriptFamilies) {
    if (rx.test(sample)) unrelatedCount++;
  }
  if (unrelatedCount >= 3) return true;

  const hasLatinOrIndic = /[A-Za-z\u0900-\u097F\u0C80-\u0CFF]/.test(sample);
  if (unrelatedCount >= 2 && hasLatinOrIndic) {
    const words = sample.split(/\s+/).filter(Boolean);
    const nonSpaceLen = sample.replace(/\s+/g, '').length;
    // Glued random vocab fragments mixed with multiple unrelated scripts
    if (words.length >= 4 && nonSpaceLen / words.length > 9.5) return true;
    if (unrelatedCount >= 2 && words.length >= 6 && !/[.!?।]\s+[A-Z]/.test(sample)) return true;
  }

  return false;
}

/**
 * Sanitizes and deduplicates raw web search results, dropping malformed entries
 * or unsafe URLs while preserving result order.
 */
export function deduplicateWebSources(
  rawSources: unknown,
  options?: {excludeWikipedia?: boolean; maxResults?: number},
): Array<{title: string; url: string; content: string}> {
  if (!Array.isArray(rawSources)) return [];
  const seenUrls = new Set<string>();
  const out: Array<{title: string; url: string; content: string}> = [];
  const limit = options?.maxResults ?? 8;

  for (const entry of rawSources) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawUrl = typeof rec.url === 'string' ? rec.url.trim() : '';
    const safeUrl = sanitizeHttpUrl(rawUrl);
    if (!safeUrl) continue;
    if (options?.excludeWikipedia && /wikipedia\.org/i.test(safeUrl)) continue;

    const canonical = safeUrl.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
    if (seenUrls.has(canonical)) continue;
    seenUrls.add(canonical);

    const rawTitle = typeof rec.title === 'string' ? rec.title.trim() : '';
    const rawContent =
      typeof rec.content === 'string'
        ? rec.content.trim()
        : typeof rec.snippet === 'string'
          ? rec.snippet.trim()
          : '';
    const title = rawTitle || safeUrl;
    out.push({title, url: safeUrl, content: rawContent});
    if (out.length >= limit) break;
  }
  return out;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function buildContextMessages(params: {
  history: ChatMessage[];
  userText: string;
  systemPrompt: string;
  memoryNotes: string;
  genSettings: GenerationSettings;
  modelId: string | null;
}): LlmMessage[] {
  const {history, userText, systemPrompt, memoryNotes, genSettings, modelId} = params;
  const mem = memoryNotes.trim();
  const sys = (systemPrompt.trim() + (mem ? `\n\nPERSISTENT USER MEMORY:\n${mem}` : '')).trim();

  // Strictly alternating user/assistant turns without empties
  const alternating: LlmMessage[] = [];
  for (const m of history) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const text = m.content.trim();
    if (!text) continue;
    const prev = alternating[alternating.length - 1];
    if (!prev) {
      if (m.role !== 'user') continue;
      alternating.push({role: m.role, content: text});
      continue;
    }
    if (prev.role === m.role) {
      alternating[alternating.length - 1] = {role: m.role, content: text};
    } else {
      alternating.push({role: m.role, content: text});
    }
  }
  while (alternating.length > 0 && alternating[alternating.length - 1].role === 'user') {
    alternating.pop();
  }

  const ctxLimit = Math.max(512, genSettings.contextLimit || 2048);
  const budget = Math.max(
    128,
    ctxLimit - genSettings.maxTokens - estimateTokens(sys) - estimateTokens(userText) - 64,
  );

  let used = 0;
  let pairs = 0;
  const kept: LlmMessage[] = [];
  for (let i = alternating.length - 1; i >= 1 && pairs < 6; i -= 2) {
    const cost = estimateTokens(alternating[i - 1].content) + estimateTokens(alternating[i].content);
    if (used + cost > budget) break;
    used += cost;
    pairs++;
    kept.unshift(alternating[i - 1], alternating[i]);
  }

  const list: LlmMessage[] = [...kept, {role: 'user', content: userText}];
  if (sys) {
    if (isGemmaModel(modelId)) {
      list[0] = {role: 'user', content: `${sys}\n\n${list[0].content}`};
    } else {
      list.unshift({role: 'system', content: sys});
    }
  }
  return list;
}

export function fitEvidencePrompt(params: {
  question: string;
  evidence: string;
  header: string;
  systemPrompt: string;
  memoryNotes: string;
  genSettings: GenerationSettings;
}): {text: string; trimmed: boolean} {
  const {question, evidence, header, systemPrompt, memoryNotes, genSettings} = params;
  const ctxLimit = Math.max(512, genSettings.contextLimit || 2048);
  const sysCost = estimateTokens(systemPrompt + memoryNotes);
  const maxChars = Math.max(320, Math.floor((ctxLimit - genSettings.maxTokens - sysCost - 80) * 3.2));
  const tail = `\n\nUSER QUESTION:\n${question}`;
  const room = Math.max(120, maxChars - header.length - tail.length);
  const trimmed = evidence.length > room;
  return {
    text: `${header}${evidence.slice(0, room)}${tail}`,
    trimmed,
  };
}

export function buildChatExportFilename(session: ChatSession): string {
  const rawTitle = (session.title || 'chat').trim().toLowerCase();
  const slug = rawTitle
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const datePart = (session.updatedAt || session.createdAt || new Date().toISOString()).slice(0, 10);
  return `kitta-${slug || 'chat'}-${datePart}.md`;
}

export function formatSessionAsMarkdown(session: ChatSession): string {
  const title = (session.title || 'Kitta Mobile AI Chat').trim();
  const lines: string[] = [
    `# ${title}`,
    '',
    `- **Session ID:** \`${session.id}\``,
    `- **Created:** ${session.createdAt}`,
    `- **Updated:** ${session.updatedAt}`,
    `- **Messages:** ${session.messages.length}`,
    '',
    '---',
    '',
  ];

  for (const msg of session.messages) {
    const roleLabel =
      msg.role === 'user' ? 'You' : msg.role === 'assistant' ? 'Kitta AI' : 'System';
    const metaParts: string[] = [msg.createdAt];
    if (msg.mode) metaParts.push(msg.mode);
    if (typeof msg.latencyMs === 'number') metaParts.push(`${msg.latencyMs} ms`);

    lines.push(`## ${roleLabel}`);
    lines.push(`_${metaParts.join(' · ')}_`);
    lines.push('');
    lines.push(msg.content.trim() || '_Empty message_');
    lines.push('');

    if (msg.knowledgeRefs && msg.knowledgeRefs.length > 0) {
      lines.push('**Local Knowledge Sources:**');
      for (const ref of msg.knowledgeRefs) {
        lines.push(`- **[${ref.label}]** \`${ref.source}\``);
      }
      lines.push('');
    }

    if (msg.sources && msg.sources.length > 0) {
      lines.push('**Web Sources:**');
      msg.sources.forEach((src, idx) => {
        const safeTitle = String(src.title || 'Source')
          .replace(/[\r\n]+/g, ' ')
          .replace(/[\[\]]/g, '')
          .trim();
        const safeUrl = sanitizeHttpUrl(src.url);
        lines.push(
          safeUrl
            ? `- **[W${idx + 1}]** [${safeTitle}](${safeUrl})`
            : `- **[W${idx + 1}]** ${safeTitle}`,
        );
      });
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}
