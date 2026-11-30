import type {ChatMessage, GenerationSettings} from '../types';

export interface ParsedCommand {
  forceMode: 'web' | 'local' | null;
  cleanText: string;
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

/**
 * Execution-layer gate for live web search. The master OFF switch must be
 * honored here — not just by hiding UI controls — so no entry point
 * (/web command, freshness auto-detect, or any future caller) can bypass it.
 */
export function shouldUseWebSearch(params: {
  forceMode: 'web' | 'local' | null;
  webEnabled: boolean;
  query: string;
}): boolean {
  const {forceMode, webEnabled, query} = params;
  if (!webEnabled) return false;
  if (forceMode === 'web') return true;
  if (forceMode === 'local') return false;
  // Web Search ON means every substantive query goes through live search —
  // keyword-gating silently forced the local model to guess on general
  // questions. Trivial input (<3 chars) stays local.
  return query.trim().length >= 3;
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

  // Exponentiation is right-associative (2^3^2 = 512) and binds tighter than
  // unary minus at the base position but looser than unary minus overall:
  // -2^2 = -(2^2) = -4.
  function parsePower(): number {
    const base = parsePrimary();
    if (tokens![pos] === '^') {
      pos++;
      return Math.pow(base, parseUnary());
    }
    return base;
  }

  function parseUnary(): number {
    if (tokens![pos] === '+') {
      pos++;
      return parseUnary();
    }
    if (tokens![pos] === '-') {
      pos++;
      return -parseUnary();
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

/**
 * Detect corrupted / runaway model output. Compact quantized models can get
 * stuck repeating a single character or phrase (in any script) without ever
 * mixing foreign characters — which naive script-mix checks miss.
 */
export function isCorruptedLlmOutput(text: string): boolean {
  const sample = String(text || '').trim();
  if (sample.length < 28) return false;
  if (/(.)\1{14,}/.test(sample)) return true;
  if (/(\S+(?:\s+\S+){0,3})\s*(?:\1\s*){3,}/.test(sample)) return true;
  if (/\S{300,}/.test(sample)) return true;

  const foreignScripts = [
    /[\u0400-\u04FF]/, // Cyrillic
    /[\u4E00-\u9FFF]/, // CJK Han
    /[\u3040-\u30FF]/, // Hiragana/Katakana
    /[\u0600-\u06FF]/, // Arabic
    /[\u0E00-\u0E7F]/, // Thai
    /[\uAC00-\uD7AF]/, // Hangul
  ];
  let hits = 0;
  for (const rx of foreignScripts) {
    if (rx.test(sample)) hits++;
  }
  if (hits >= 3) return true;
  if (hits >= 2 && /[A-Za-z\u0900-\u097F\u0C80-\u0CFF]/.test(sample)) {
    const words = sample.split(/\s+/).filter(Boolean);
    const nonSpace = sample.replace(/\s+/g, '').length;
    if (words.length >= 4 && nonSpace / words.length > 9.5) return true;
  }
  return false;
}

export function estimateTokens(text: string): number {
  return Math.ceil(String(text || '').length / 3.2);
}

export function isGemmaModel(modelId: string | null): boolean {
  return /gemma/i.test(modelId || '');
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
