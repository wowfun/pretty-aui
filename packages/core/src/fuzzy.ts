export interface FuzzyHighlightRange {
  readonly start: number;
  readonly end: number;
}

export interface FuzzyMatchResult {
  readonly score: number;
  readonly ranges: readonly FuzzyHighlightRange[];
}

export interface PreparedFuzzyQuery {
  readonly raw: string;
  readonly norm: string;
  readonly isAscii: boolean;
  readonly chars: readonly string[];
}

interface UnicodeUnit {
  readonly cp: string;
  readonly start: number;
  readonly end: number;
}

const COMBINING_MARK_RE = /\p{M}/u;

const SCORE_EXACT = 10_000;
const SCORE_PREFIX = 8_000;
const SCORE_SUBSTRING = 6_000;
const SCORE_SUBSTRING_BOUNDARY_BONUS = 800;
const SCORE_SUBSEQUENCE_BASE = 1_000;
const MAX_LENGTH_PENALTY = 400;
const MAX_SUBSEQUENCE_LENGTH_PENALTY = 240;
const MAX_SUBSTRING_INDEX_PENALTY = 200;
const MAX_SUBSTRING_BOUNDARY_CHECKS = 8;
const MAX_CANDIDATE_STARTS = 12;
const MAX_PREPARED_TEXT_CACHE = 8_192;

const preparedUnicodeCache = /* @__PURE__ */ new Map<
  string,
  readonly UnicodeUnit[]
>();

function getPreparedUnicodeUnits(text: string): readonly UnicodeUnit[] {
  const cached = preparedUnicodeCache.get(text);
  if (cached) {
    // Refresh recency for O(1) LRU eviction instead of clearing the entire cache at capacity.
    preparedUnicodeCache.delete(text);
    preparedUnicodeCache.set(text, cached);
    return cached;
  }
  const units = toUnicodeUnits(text);
  if (preparedUnicodeCache.size >= MAX_PREPARED_TEXT_CACHE) {
    const oldestKey = preparedUnicodeCache.keys().next().value;
    if (oldestKey !== undefined) {
      preparedUnicodeCache.delete(oldestKey);
    }
  }
  preparedUnicodeCache.set(text, units);
  return units;
}

// Reusable scratch buffer for O(N) backward max-position computation on short queries.
let maxPosScratch = new Int32Array(64);
let pickedScratch = new Int32Array(64);

function ensureScratch(len: number): void {
  if (len > maxPosScratch.length) {
    const nextSize = Math.max(len, maxPosScratch.length * 2);
    maxPosScratch = new Int32Array(nextSize);
    pickedScratch = new Int32Array(nextSize);
  }
}

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 128) return false;
  }
  return true;
}

function isWordBoundary(text: string, utf16Index: number): boolean {
  if (utf16Index <= 0) return true;
  const prev = text.charCodeAt(utf16Index - 1);
  if (
    prev === 47 || // /
    prev === 92 || // \
    prev === 32 || // space
    prev === 9 || // tab
    prev === 45 || // -
    prev === 95 || // _
    prev === 46 || // .
    prev === 58 || // :
    prev === 40 || // (
    prev === 91 // [
  ) {
    return true;
  }
  const cur = text.charCodeAt(utf16Index);
  return prev >= 97 && prev <= 122 && cur >= 65 && cur <= 90;
}

/**
 * Normalizes and pre-splits a search query once so batch filtering never repeats normalization.
 */
export function prepareFuzzyQuery(rawQuery: string): PreparedFuzzyQuery | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;
  const rawAscii = isPureAscii(trimmed);
  const norm = rawAscii
    ? trimmed.toLowerCase()
    : trimmed.normalize("NFC").toLowerCase();
  if (norm.length === 0) return null;
  const isAscii = rawAscii || isPureAscii(norm);
  const chars = Array.from(norm);
  return { raw: trimmed, norm, isAscii, chars };
}

/**
 * Clusters base code points with trailing combining marks / Hangul Jamo, normalizes each cluster
 * to NFC lowercase, and maps every resulting code point back to its exact UTF-16 span in `text`.
 */
function toUnicodeUnits(text: string): UnicodeUnit[] {
  const units: UnicodeUnit[] = [];
  const len = text.length;
  let idx = 0;
  while (idx < len) {
    const clusterStart = idx;
    const cp = text.codePointAt(idx)!;
    idx += cp > 0xffff ? 2 : 1;
    // Absorb trailing combining marks and Hangul medial/trailing Jamo into the cluster.
    while (idx < len) {
      const nextCp = text.codePointAt(idx)!;
      const nextLen = nextCp > 0xffff ? 2 : 1;
      const nextStr = text.slice(idx, idx + nextLen);
      const isHangulTrailing = nextCp >= 0x1160 && nextCp <= 0x11ff;
      if (!isHangulTrailing && !COMBINING_MARK_RE.test(nextStr)) {
        break;
      }
      idx += nextLen;
    }
    const clusterEnd = idx;
    const folded = text
      .slice(clusterStart, clusterEnd)
      .normalize("NFC")
      .toLowerCase();
    for (const foldedCp of folded) {
      units.push({ cp: foldedCp, start: clusterStart, end: clusterEnd });
    }
  }
  return units;
}

function buildAsciiRanges(
  picked: Int32Array,
  qLen: number,
  offset: number,
): FuzzyHighlightRange[] {
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < qLen; i += 1) {
    const pos = picked[i]! + offset;
    const prev = ranges[ranges.length - 1];
    if (prev && pos <= prev.end) {
      if (pos + 1 > prev.end) prev.end = pos + 1;
    } else {
      ranges.push({ start: pos, end: pos + 1 });
    }
  }
  return ranges;
}

const SCORE_CONSECUTIVE_BASE = 24;
const SCORE_CONSECUTIVE_STEP = 4;
const SCORE_CONSECUTIVE_CAP = 24;
const SCORE_GAP_CAP = 20;
const SCORE_GAP_WEIGHT = 2;
const SCORE_START_BOUNDARY = 40;
const SCORE_WORD_BOUNDARY = 30;
const SCORE_START_OFFSET_WEIGHT = 4;
const SCATTER_SPAN_FACTOR = 3;
const SCATTER_MAX_GAP = 8;

function isScatteredSubsequence(
  qLen: number,
  span: number,
  maxGap: number,
  boundaryCount: number,
  consecutiveCount: number,
): boolean {
  if (qLen < 4) return false;
  if (boundaryCount >= 2 || consecutiveCount >= qLen - 2) return false;
  return span > qLen * SCATTER_SPAN_FACTOR || maxGap > SCATTER_MAX_GAP;
}

function scoreSubsequenceCandidates(
  text: string,
  qLen: number,
  tLen: number,
  maxStart: number,
  scoreOnly: boolean,
  matchesAt: (index: number, queryIdx: number) => boolean,
  utf16OffsetAt: (index: number) => number,
  buildRanges: () => FuzzyHighlightRange[],
): FuzzyMatchResult | null {
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestRanges: FuzzyHighlightRange[] = [];
  let startsTried = 0;

  const evaluateStart = (start: number): void => {
    let cursor = start;
    let score = 0;
    let prevIdx = -2;
    let consecutiveRun = 0;
    let consecutiveCount = 0;
    let boundaryCount = 0;
    let maxGap = 0;

    for (let k = 0; k < qLen; k += 1) {
      const limit = maxPosScratch[k]!;
      let found = -1;
      let bestBoundary = -1;
      for (let ti = cursor; ti <= limit; ti += 1) {
        if (matchesAt(ti, k)) {
          if (found === -1) found = ti;
          if (ti === prevIdx + 1 || isWordBoundary(text, utf16OffsetAt(ti))) {
            bestBoundary = ti;
            break;
          }
        }
      }
      const picked = bestBoundary !== -1 ? bestBoundary : found;
      if (picked === -1) return;

      pickedScratch[k] = picked;
      if (picked === prevIdx + 1) {
        consecutiveRun += 1;
        consecutiveCount += 1;
        score +=
          SCORE_CONSECUTIVE_BASE +
          Math.min(
            consecutiveRun * SCORE_CONSECUTIVE_STEP,
            SCORE_CONSECUTIVE_CAP,
          );
      } else {
        consecutiveRun = 0;
        if (prevIdx >= 0) {
          const gap = picked - prevIdx - 1;
          if (gap > maxGap) maxGap = gap;
          score -= Math.min(gap, SCORE_GAP_CAP) * SCORE_GAP_WEIGHT;
        }
      }
      if (picked === 0) {
        boundaryCount += 1;
        score += SCORE_START_BOUNDARY;
      } else if (isWordBoundary(text, utf16OffsetAt(picked))) {
        boundaryCount += 1;
        score += SCORE_WORD_BOUNDARY;
      }
      prevIdx = picked;
      cursor = picked + 1;
    }

    const span = prevIdx - start + 1;
    if (
      isScatteredSubsequence(
        qLen,
        span,
        maxGap,
        boundaryCount,
        consecutiveCount,
      )
    ) {
      return;
    }
    score +=
      SCORE_SUBSEQUENCE_BASE -
      start * SCORE_START_OFFSET_WEIGHT -
      Math.min(tLen, MAX_SUBSEQUENCE_LENGTH_PENALTY);
    if (score > bestScore) {
      bestScore = score;
      if (!scoreOnly) {
        bestRanges = buildRanges();
      }
    }
  };

  let lastTriedStart = -1;
  for (
    let start = 0;
    start <= maxStart && startsTried < MAX_CANDIDATE_STARTS;
    start += 1
  ) {
    if (!matchesAt(start, 0)) continue;
    startsTried += 1;
    lastTriedStart = start;
    evaluateStart(start);
  }
  // Always evaluate the rightmost valid start if capped early so tight suffix matches are never skipped.
  if (lastTriedStart < maxStart) {
    evaluateStart(maxStart);
  }

  return bestScore > Number.NEGATIVE_INFINITY
    ? { score: bestScore, ranges: bestRanges }
    : null;
}

function matchAsciiFast(
  query: PreparedFuzzyQuery,
  text: string,
  scoreOnly: boolean,
  rangeOffset: number,
): FuzzyMatchResult | null {
  const qNorm = query.norm;
  const qLen = qNorm.length;
  const tLen = text.length;
  if (tLen < qLen) return null;

  const lower = text.toLowerCase();

  if (lower === qNorm) {
    return {
      score: SCORE_EXACT - Math.min(tLen, MAX_LENGTH_PENALTY),
      ranges: scoreOnly
        ? []
        : [{ start: rangeOffset, end: rangeOffset + tLen }],
    };
  }

  if (lower.startsWith(qNorm)) {
    return {
      score: SCORE_PREFIX - Math.min(tLen, MAX_LENGTH_PENALTY),
      ranges: scoreOnly
        ? []
        : [{ start: rangeOffset, end: rangeOffset + qLen }],
    };
  }

  // Contiguous substring search: inspect occurrences to prefer a word-boundary match.
  const subIdx = lower.indexOf(qNorm);
  if (subIdx !== -1) {
    let bestIdx = subIdx;
    let bestBoundary = isWordBoundary(text, subIdx);
    let bestScore =
      SCORE_SUBSTRING +
      (bestBoundary ? SCORE_SUBSTRING_BOUNDARY_BONUS : 0) -
      Math.min(subIdx, MAX_SUBSTRING_INDEX_PENALTY) * 6 -
      Math.min(tLen, MAX_LENGTH_PENALTY);

    if (!bestBoundary) {
      let searchFrom = subIdx + 1;
      let checked = 1;
      while (checked < MAX_SUBSTRING_BOUNDARY_CHECKS) {
        const nextIdx = lower.indexOf(qNorm, searchFrom);
        if (nextIdx === -1) break;
        checked += 1;
        if (isWordBoundary(text, nextIdx)) {
          const candidateScore =
            SCORE_SUBSTRING +
            SCORE_SUBSTRING_BOUNDARY_BONUS -
            Math.min(nextIdx, MAX_SUBSTRING_INDEX_PENALTY) * 6 -
            Math.min(tLen, MAX_LENGTH_PENALTY);
          if (candidateScore > bestScore) {
            bestIdx = nextIdx;
            bestBoundary = true;
            bestScore = candidateScore;
          }
          break;
        }
        searchFrom = nextIdx + 1;
      }
    }

    return {
      score: bestScore,
      ranges: scoreOnly
        ? []
        : [{ start: rangeOffset + bestIdx, end: rangeOffset + bestIdx + qLen }],
    };
  }

  // Backward O(N) subsequence feasibility pass computing rightmost valid index per query char.
  ensureScratch(qLen);
  let qi = qLen - 1;
  let targetCode = qNorm.charCodeAt(qi);
  for (let ti = tLen - 1; ti >= 0 && qi >= 0; ti -= 1) {
    if (lower.charCodeAt(ti) === targetCode) {
      maxPosScratch[qi] = ti;
      qi -= 1;
      if (qi >= 0) targetCode = qNorm.charCodeAt(qi);
    }
  }
  if (qi >= 0) return null;

  return scoreSubsequenceCandidates(
    text,
    qLen,
    tLen,
    maxPosScratch[0]!,
    scoreOnly,
    (index, queryIdx) => lower.charCodeAt(index) === qNorm.charCodeAt(queryIdx),
    (index) => index,
    () => buildAsciiRanges(pickedScratch, qLen, rangeOffset),
  );
}

function buildUnicodeRanges(
  units: readonly UnicodeUnit[],
  picked: Int32Array,
  qLen: number,
  offset: number,
): FuzzyHighlightRange[] {
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < qLen; i += 1) {
    const u = units[picked[i]!]!;
    const start = u.start + offset;
    const end = u.end + offset;
    if (end <= start) continue;
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end) {
      if (end > prev.end) prev.end = end;
    } else {
      ranges.push({ start, end });
    }
  }
  return ranges;
}

function matchUnicodeUnits(
  query: PreparedFuzzyQuery,
  text: string,
  units: readonly UnicodeUnit[],
  scoreOnly: boolean,
  rangeOffset: number,
): FuzzyMatchResult | null {
  const qChars = query.chars;
  const qLen = qChars.length;
  const uLen = units.length;
  if (uLen < qLen) return null;

  // Exact match
  if (uLen === qLen) {
    let exact = true;
    for (let i = 0; i < qLen; i += 1) {
      if (units[i]!.cp !== qChars[i]) {
        exact = false;
        break;
      }
    }
    if (exact) {
      return {
        score: SCORE_EXACT - Math.min(text.length, MAX_LENGTH_PENALTY),
        ranges: scoreOnly
          ? []
          : [{ start: rangeOffset, end: rangeOffset + text.length }],
      };
    }
  }

  // Prefix match
  let isPrefix = true;
  for (let i = 0; i < qLen; i += 1) {
    if (units[i]!.cp !== qChars[i]) {
      isPrefix = false;
      break;
    }
  }
  if (isPrefix) {
    const endUtf16 = units[qLen - 1]!.end;
    return {
      score: SCORE_PREFIX - Math.min(text.length, MAX_LENGTH_PENALTY),
      ranges: scoreOnly
        ? []
        : [{ start: rangeOffset, end: rangeOffset + endUtf16 }],
    };
  }

  // Contiguous substring match over unit indices (bounded boundary checks matching ASCII path).
  let bestSubUnit = -1;
  let bestSubScore = Number.NEGATIVE_INFINITY;
  let checkedSubstrings = 0;
  for (let i = 0; i <= uLen - qLen; i += 1) {
    if (units[i]!.cp !== qChars[0]) continue;
    let matched = true;
    for (let k = 1; k < qLen; k += 1) {
      if (units[i + k]!.cp !== qChars[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    checkedSubstrings += 1;
    const isBoundary = isWordBoundary(text, units[i]!.start);
    const candidateScore =
      SCORE_SUBSTRING +
      (isBoundary ? SCORE_SUBSTRING_BOUNDARY_BONUS : 0) -
      Math.min(i, MAX_SUBSTRING_INDEX_PENALTY) * 6 -
      Math.min(text.length, MAX_LENGTH_PENALTY);
    if (candidateScore > bestSubScore) {
      bestSubScore = candidateScore;
      bestSubUnit = i;
      if (isBoundary) break;
    }
    if (checkedSubstrings >= MAX_SUBSTRING_BOUNDARY_CHECKS) break;
  }
  if (bestSubUnit !== -1) {
    const startUtf16 = units[bestSubUnit]!.start;
    const endUtf16 = units[bestSubUnit + qLen - 1]!.end;
    return {
      score: bestSubScore,
      ranges: scoreOnly
        ? []
        : [{ start: rangeOffset + startUtf16, end: rangeOffset + endUtf16 }],
    };
  }

  // Backward O(N) feasibility pass
  ensureScratch(qLen);
  let qi = qLen - 1;
  for (let ui = uLen - 1; ui >= 0 && qi >= 0; ui -= 1) {
    if (units[ui]!.cp === qChars[qi]) {
      maxPosScratch[qi] = ui;
      qi -= 1;
    }
  }
  if (qi >= 0) return null;

  return scoreSubsequenceCandidates(
    text,
    qLen,
    text.length,
    maxPosScratch[0]!,
    scoreOnly,
    (index, queryIdx) => units[index]!.cp === qChars[queryIdx],
    (index) => units[index]!.start,
    () => buildUnicodeRanges(units, pickedScratch, qLen, rangeOffset),
  );
}

/**
 * Matches a pre-prepared query against `text`, skipping highlight range allocation when
 * `scoreOnly` is `true`.
 */
export function matchPreparedFuzzy(
  query: PreparedFuzzyQuery,
  text: string,
  scoreOnly = false,
  rangeOffset = 0,
): FuzzyMatchResult | null {
  if (!text) return null;
  // Early length rejection before Unicode clustering (accounts for rare 1->2 lowercase expansion like U+0130).
  if (text.length * 2 < query.chars.length) return null;
  if (isPureAscii(text)) {
    // An ASCII candidate can never match a query containing non-ASCII code points.
    if (!query.isAscii) return null;
    return matchAsciiFast(query, text, scoreOnly, rangeOffset);
  }
  const units = getPreparedUnicodeUnits(text);
  return matchUnicodeUnits(query, text, units, scoreOnly, rangeOffset);
}

/**
 * Scores `rawQuery` against `text` using ranked exact -> prefix -> contiguous substring -> fuzzy
 * subsequence matching, returning exact merged UTF-16 highlight ranges in `text`.
 */
export function fuzzyMatchText(
  rawQuery: string,
  text: string,
): FuzzyMatchResult | null {
  const prepared = prepareFuzzyQuery(rawQuery);
  if (!prepared) {
    return { score: 0, ranges: [] };
  }
  return matchPreparedFuzzy(prepared, text, false, 0);
}
