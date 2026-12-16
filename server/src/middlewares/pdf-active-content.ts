import { setImmediate as yieldToEventLoop } from 'timers/promises';
import { open } from 'fs/promises';
import zlib from 'zlib';
import type { UploadFile } from './upload-file';

/**
 * Detection of executable active content inside a structurally valid PDF.
 *
 * This is content analysis, not signature checking: a file can pass every magic-byte test and
 * still carry `/OpenAction → /S /JavaScript`, which runs when the document is opened.
 *
 * Three decisions shape what is matched:
 *
 * 1. **Only object definitions are scanned, never stream bodies.** An action dictionary can only
 *    appear in an object definition; page-drawing commands cannot contain one. Scanning rendered
 *    text as well would reject any document that merely *discusses* `/JavaScript`.
 * 2. **Rules match the construct, not the keyword.** `/S /JavaScript` is unambiguous; a bare
 *    `/OpenAction` is not, and is deliberately allowed (it usually just sets the initial zoom).
 * 3. **Names are decoded before matching.** PDF permits `#xx` hex escapes inside names, so
 *    `/S /J#61vaScript` is the same action to a viewer and must be the same to the scanner.
 *
 * ## Why this streams
 *
 * The scan is a single forward pass, so it never needed random access — but an earlier version
 * took the whole file as a `Buffer`, which put a hard ceiling on the size it would look at. Past
 * that ceiling the outcome was `inconclusive`, and an inconclusive scan *stores* the file. A site
 * that raised its upload limit for large brochures therefore got exactly the wrong trade: the
 * bigger the PDF, the less it was checked.
 *
 * The traversal is now a state machine over fixed-size chunks. Decision 1 above is what makes that
 * cheap: the bulk of any large PDF is non-object stream bodies — images, fonts, page content — and
 * those are deliberately not scanned, so they are discarded as they pass rather than accumulated.
 * Peak memory is bounded by the caps below no matter how large the file is, and there is no size at
 * which the scan declines to run.
 *
 * ## Why the budgets are about decompression, not stream count
 *
 * Skipping a stream body is a `Buffer.indexOf` over bytes already in hand, so the number of streams
 * is not the expensive axis — inflating them is. Budgets therefore cap decompression work. Capping
 * stream *count* would quietly reintroduce the original flaw, because a large PDF has thousands of
 * streams and would trip the cap on size alone.
 *
 * Two shape choices keep the pass linear rather than quadratic:
 *
 * - Searches advance a `cursor` instead of re-scanning `pending` from the start. A PDF can hold
 *   ~30k tiny streams per megabyte; re-searching each time would be O(bytes²) and is a hang, not a
 *   slowdown. The original whole-file version had the same trap and solved it the same way.
 * - Consumed bytes are dropped by compaction on a threshold, so the buffer does not grow with the
 *   file and compaction cost is amortised.
 */

/** Bounds on decompression work — a small PDF can inflate to gigabytes (zip bomb). */
const MAX_OBJECT_STREAMS_INFLATED = 250;
const MAX_INFLATED_BYTES_PER_STREAM = 4 * 1024 * 1024;
const MAX_TOTAL_INFLATED_BYTES = 32 * 1024 * 1024;

/**
 * Compressed size of a single object stream we are willing to hold.
 *
 * Needed because the inflate path tries zlib first and falls back to raw deflate, and a retry
 * requires the input again. Object streams hold object definitions rather than page content, so
 * they are small in practice; one over this size is reported as undecompressable, which surfaces
 * as `inconclusive` rather than a silent pass.
 */
const MAX_OBJSTM_INPUT_BYTES = 4 * 1024 * 1024;

/** Read granularity. Only ever one of these is live at a time. */
const CHUNK_BYTES = 1024 * 1024;

/**
 * Cap on a single object-definition region held for matching. Regions are normally a few KB; a
 * PDF with no stream boundaries at all could otherwise grow this without limit.
 */
const MAX_PENDING_OBJECT_BYTES = 8 * 1024 * 1024;

/** Drop consumed bytes once this much has accumulated behind the region start. */
const COMPACT_THRESHOLD_BYTES = 256 * 1024;

/** How far back from a `stream` keyword to look for the object's dictionary. */
const DICT_LOOKBACK = 4096;

/** Bytes kept behind the region start so the `endstream` prefix test always has context. */
const LOOKBACK_MARGIN = 3;

const STREAM_KEYWORD = 'stream';
const END_STREAM_KEYWORD = 'endstream';
const CR = 0x0d;
const LF = 0x0a;

type ActiveContentRule = { pattern: RegExp; reason: string };

const ACTIVE_CONTENT_RULES: ActiveContentRule[] = [
  {
    // The JavaScript action subtype. `/S` also introduces /GoTo, /URI, /Transparency and
    // others, so pairing it with /JavaScript is what makes this unambiguous.
    pattern: /\/S\s*\/JavaScript\b/,
    reason: 'a JavaScript action (/S /JavaScript)',
  },
  {
    // Document-level scripts hang off a name tree: /Names << /JavaScript [ … ] >>
    pattern: /\/JavaScript\s*\[/,
    reason: 'a document-level JavaScript name tree',
  },
  {
    // The payload itself, as a literal string, hex string, or indirect reference.
    pattern: /\/JS\s*(?:[(<]|\d+\s+\d+\s+R\b)/,
    reason: 'an embedded JavaScript payload (/JS)',
  },
  {
    // Runs an external program. No legitimate use in a web-published document.
    pattern: /\/Launch\b/,
    reason: 'a /Launch action, which starts an external program',
  },
];

export type PdfActiveContentScan =
  | { outcome: 'clean' }
  | { outcome: 'blocked'; errorMessage: string; diagnostic: string }
  /** Encrypted or partly undecompressable — a clean result would not be meaningful. */
  | { outcome: 'inconclusive'; diagnostic: string };

function blocked(rule: ActiveContentRule, where: string): PdfActiveContentScan {
  return {
    outcome: 'blocked',
    errorMessage: `PDF rejected: it contains ${rule.reason}. This can run code when the document is opened.`,
    diagnostic: `matched ${rule.pattern} in ${where}`,
  };
}

/**
 * Resolve `#xx` escapes inside PDF name tokens only, so `/J#61vaScript` matches the JavaScript
 * rule. Scoped to names — decoding the whole file would invent matches out of ordinary text.
 */
function decodePdfNames(text: string): string {
  if (!text.includes('#')) return text;
  return text.replace(/\/[^\s/<>[\](){}%]+/g, (name) =>
    name.replace(/#([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  );
}

/**
 * Strip PDF line comments while respecting literal and hex strings. Comments are whitespace in PDF
 * syntax, so replacing them with spaces keeps `/S %comment\n /JavaScript` matchable instead of
 * letting a comment split a construct past every rule.
 */
function stripPdfComments(text: string): string {
  let out = '';
  let literalDepth = 0;
  let escaped = false;
  let inComment = false;
  let inHexString = false;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inComment) {
      if (c === CR || c === LF) {
        inComment = false;
        out += text[i];
      } else {
        out += ' ';
      }
      continue;
    }
    if (literalDepth > 0) {
      out += text[i];
      if (escaped) {
        escaped = false;
      } else if (c === 0x5c) {
        escaped = true;
      } else if (c === 0x28) {
        literalDepth++;
      } else if (c === 0x29) {
        literalDepth--;
      }
      continue;
    }
    if (inHexString) {
      out += text[i];
      if (c === 0x3e) inHexString = false;
      continue;
    }
    if (c === 0x25) {
      inComment = true;
      out += ' ';
      continue;
    }
    if (c === 0x28) {
      literalDepth = 1;
      out += text[i];
      continue;
    }
    if (c === 0x3c) {
      if (text.charCodeAt(i + 1) === 0x3c) {
        out += '<<';
        i++;
        continue;
      }
      inHexString = true;
      out += text[i];
      continue;
    }
    out += text[i];
  }
  return out;
}

/** Test one chunk of object-definition text, raw and with names decoded, after comment removal. */
function matchRule(chunk: string): ActiveContentRule | null {
  const stripped = stripPdfComments(chunk);
  const decoded = decodePdfNames(stripped);
  for (const rule of ACTIVE_CONTENT_RULES) {
    if (rule.pattern.test(stripped) || (decoded !== stripped && rule.pattern.test(decoded))) {
      return rule;
    }
  }
  return null;
}

const directLengthPattern = /\s+(\d+)\b(?!\s+\d+\s+R\b)/y;
const indirectLengthPattern = /\s+\d+\s+\d+\s+R\b/y;

/**
 * Update dictionary state from a scanned object-definition region. Kept across region truncation
 * so a padded dictionary keeps its /ObjStm and /Length flags until its stream begins.
 */
function updateDictionaryState(state: ScanState, decodedText: string): void {
  const tokenPattern = /\/(?:ObjStm|Length)\b|\bendobj\b/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(decodedText))) {
    if (match[0] === 'endobj') {
      state.currentObjStm = false;
      state.currentStreamLength = null;
      continue;
    }
    if (match[0] === '/ObjStm') {
      state.currentObjStm = true;
      continue;
    }
    const start = match.index + match[0].length;
    directLengthPattern.lastIndex = start;
    const direct = directLengthPattern.exec(decodedText);
    if (direct) {
      state.currentStreamLength = Number(direct[1]);
      continue;
    }
    indirectLengthPattern.lastIndex = start;
    if (indirectLengthPattern.exec(decodedText)) {
      state.currentStreamLength = null;
    }
  }
}

/**
 * Sequential chunks of the upload.
 *
 * The read buffer is reused between iterations, so a consumer that keeps bytes must copy them.
 * The scanner concatenates into `pending`, which copies.
 */
async function* readChunks(file: UploadFile): AsyncGenerator<Buffer> {
  if (file.buffer) {
    for (let offset = 0; offset < file.buffer.length; offset += CHUNK_BYTES) {
      yield file.buffer.subarray(offset, Math.min(offset + CHUNK_BYTES, file.buffer.length));
    }
    return;
  }

  const handle = await open(file.filepath, 'r');
  try {
    const buf = Buffer.allocUnsafe(CHUNK_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, CHUNK_BYTES, null);
      if (bytesRead <= 0) return;
      yield buf.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}

/** Inflate a Flate stream, refusing to allocate more than the per-stream cap. */
function tryInflate(bytes: Buffer): Promise<Buffer | null> {
  const options = { maxOutputLength: MAX_INFLATED_BYTES_PER_STREAM };
  return new Promise((resolve) => {
    zlib.inflate(bytes, options, (err, out) => {
      if (!err) return resolve(out);
      // Some producers omit the zlib header.
      zlib.inflateRaw(bytes, options, (rawErr, rawOut) => resolve(rawErr ? null : rawOut));
    });
  });
}

function isPdfStreamPrecedingByte(byte: number): boolean {
  return (
    byte === 0x00 || // NUL
    byte === 0x09 || // TAB
    byte === 0x0a || // LF
    byte === 0x0c || // FF
    byte === 0x0d || // CR
    byte === 0x20 || // SPACE
    byte === 0x3e // '>' (from '>>stream')
  );
}

type LexState = {
  /** Index in `pending` up to which lexical state has been consumed. */
  pos: number;
  literalDepth: number;
  escaped: boolean;
  inHexString: boolean;
  inLineComment: boolean;
};

function freshLex(pos: number): LexState {
  return {
    pos,
    literalDepth: 0,
    escaped: false,
    inHexString: false,
    inLineComment: false,
  };
}

/**
 * Find the next real `stream` keyword by scanning forward with persistent PDF lexical state.
 *
 * This replaces the old backward line-comment scan (O(tokens * line length)) and tracks literal
 * strings, hex strings and comments across chunks/compaction. `stream` inside a string or comment
 * is therefore ignored, and a comment longer than the pending buffer cannot lose its state.
 */
function findNextStreamKeyword(state: ScanState, final: boolean): number {
  const buf = state.pending;
  const len = buf.length;
  const lex = state.lex;
  const start = lex.pos;
  const tailReserve = final ? 0 : STREAM_KEYWORD.length + 1;
  const limit = final ? len : Math.max(start, len - tailReserve);
  let i = start;

  while (i < limit) {
    const b = buf[i];

    if (lex.inLineComment) {
      if (b === CR || b === LF) lex.inLineComment = false;
      i++;
      continue;
    }

    if (lex.literalDepth > 0) {
      if (lex.escaped) {
        lex.escaped = false;
      } else if (b === 0x5c) {
        lex.escaped = true;
      } else if (b === 0x28) {
        lex.literalDepth++;
      } else if (b === 0x29) {
        lex.literalDepth--;
      }
      i++;
      continue;
    }

    if (lex.inHexString) {
      if (b === 0x3e) lex.inHexString = false;
      i++;
      continue;
    }

    if (b === 0x25) {
      lex.inLineComment = true;
      i++;
      continue;
    }
    if (b === 0x28) {
      lex.literalDepth = 1;
      i++;
      continue;
    }
    if (b === 0x3c) {
      if (i + 1 < len && buf[i + 1] === 0x3c) {
        i += 2;
        continue;
      }
      if (i + 1 >= len && !final) break;
      lex.inHexString = true;
      i++;
      continue;
    }

    if (
      b === 0x73 &&
      i + STREAM_KEYWORD.length <= len &&
      buf.toString('latin1', i, i + STREAM_KEYWORD.length) === STREAM_KEYWORD
    ) {
      const before = i > 0 ? buf[i - 1] : null;
      const afterIndex = i + STREAM_KEYWORD.length;
      const after = afterIndex < len ? buf[afterIndex] : null;
      if ((before === null || isPdfStreamPrecedingByte(before)) && (after === CR || after === LF)) {
        lex.pos = i;
        return i;
      }
    }
    i++;
  }

  lex.pos = i;
  return -1;
}

type ScanState = {
  mode: 'objects' | 'stream';
  /** Buffered bytes not yet released. */
  pending: Buffer;
  /** Start of the current object-definition region, or of the unconsumed stream body. */
  regionStart: number;
  /** Search position; never behind `regionStart`. */
  cursor: number;
  /** Lexical state for finding `stream` outside strings and comments. */
  lex: LexState;
  /** Set by dictionary tokens seen since the last endobj/stream. */
  currentObjStm: boolean;
  currentStreamLength: number | null;
  /** Remaining body bytes when the stream dictionary has a direct /Length. */
  streamBytesRemaining: number | null;
  /** The stream being skipped is an /ObjStm, so its body must be inflated and scanned. */
  inObjStm: boolean;
  objStmInput: Buffer[];
  objStmInputBytes: number;
  objStmOverflowed: boolean;
  objStmInflated: number;
  encrypted: boolean;
  undecompressed: number;
  totalInflated: number;
};

/**
 * Scan a PDF for executable active content.
 *
 * Reads the file in chunks; peak memory is bounded by the caps above regardless of file size, so
 * there is no size at which this declines to look.
 */
export async function scanPdfActiveContent(file: UploadFile): Promise<PdfActiveContentScan> {
  const state: ScanState = {
    mode: 'objects',
    pending: Buffer.alloc(0),
    regionStart: 0,
    cursor: 0,
    lex: freshLex(0),
    currentObjStm: false,
    currentStreamLength: null,
    streamBytesRemaining: null,
    inObjStm: false,
    objStmInput: [],
    objStmInputBytes: 0,
    objStmOverflowed: false,
    objStmInflated: 0,
    encrypted: false,
    undecompressed: 0,
    totalInflated: 0,
  };

  try {
    for await (const chunk of readChunks(file)) {
      state.pending =
        state.pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([state.pending, chunk]);

      const hit = await advance(state, false);
      if (hit) return hit;

      compact(state);
      // Keep the request loop responsive on large files.
      await yieldToEventLoop();
    }

    const hit = await advance(state, true);
    if (hit) return hit;

    // `/Encrypt` means strings and streams are ciphertext, so a clean result proves nothing.
    if (state.encrypted) {
      return {
        outcome: 'inconclusive',
        diagnostic: 'PDF is encrypted — active-content scanning could not inspect its objects',
      };
    }
    if (state.undecompressed > 0) {
      return {
        outcome: 'inconclusive',
        diagnostic: `${state.undecompressed} object stream(s) could not be decompressed or exceeded the scan budget`,
      };
    }

    return { outcome: 'clean' };
  } catch {
    return { outcome: 'inconclusive', diagnostic: 'active-content scan failed to parse the file' };
  }
}

/** Release bytes behind the region start once enough have built up. */
function compact(state: ScanState) {
  const dropTo = state.regionStart - LOOKBACK_MARGIN;
  if (dropTo < COMPACT_THRESHOLD_BYTES) return;
  state.pending = Buffer.from(state.pending.subarray(dropTo));
  state.regionStart -= dropTo;
  state.cursor -= dropTo;
  state.lex.pos = Math.max(0, state.lex.pos - dropTo);
}

/**
 * Consume as much of `pending` as possible, alternating between object-definition regions
 * (scanned) and stream bodies (skipped, except object streams).
 *
 * `atEof` releases the retained tails that exist only so a keyword split across a chunk boundary
 * can still be found.
 */
async function advance(state: ScanState, atEof: boolean): Promise<PdfActiveContentScan | null> {
  for (;;) {
    if (state.mode === 'objects') {
      const keywordAt = findNextStreamKeyword(state, atEof);

      if (keywordAt === -1) {
        state.cursor = state.lex.pos;

        const regionLength = state.pending.length - state.regionStart;
        if (atEof || regionLength > MAX_PENDING_OBJECT_BYTES) {
          const hit = scanObjectRegion(state, state.pending.length);
          if (hit) return hit;

          if (atEof) {
            state.regionStart = state.pending.length;
            state.cursor = state.pending.length;
            state.lex.pos = state.pending.length;
          } else {
            // Keep a lookback window: the rules span tens of bytes, so a DICT_LOOKBACK overlap
            // cannot hide a match, and the window doubles as dictionary context.
            state.regionStart = Math.max(0, state.pending.length - DICT_LOOKBACK);
            state.cursor = Math.max(state.regionStart, state.cursor);
          }
        }
        return null;
      }

      // The line ending after `stream` decides where the body starts, so wait for both bytes.
      if (!atEof && state.pending.length < keywordAt + STREAM_KEYWORD.length + 2) {
        state.cursor = keywordAt;
        return null;
      }

      const hit = scanObjectRegion(state, keywordAt);
      if (hit) return hit;

      let bodyStart = keywordAt + STREAM_KEYWORD.length;
      if (state.pending[bodyStart] === CR) bodyStart++;
      if (state.pending[bodyStart] === LF) bodyStart++;

      const streamLength = state.currentStreamLength;
      state.inObjStm = state.currentObjStm;
      state.currentObjStm = false;
      state.currentStreamLength = null;
      state.streamBytesRemaining = streamLength;
      state.objStmInput = [];
      state.objStmInputBytes = 0;
      state.objStmOverflowed = false;
      state.mode = 'stream';
      state.regionStart = bodyStart;
      state.cursor = bodyStart;
      state.lex = freshLex(bodyStart);
      continue;
    }

    // Prefer the dictionary's declared /Length. Raw `endstream` search stops at the first matching
    // bytes inside compressed data, truncating object streams and hiding their contents.
    if (state.streamBytesRemaining !== null) {
      const available = state.pending.length - state.cursor;
      if (available > 0) {
        const take = Math.min(available, state.streamBytesRemaining);
        const end = state.cursor + take;
        if (state.inObjStm) {
          collectObjStm(state, state.pending.subarray(state.cursor, end));
        }
        state.cursor = end;
        state.regionStart = end;
        state.streamBytesRemaining -= take;

        if (state.streamBytesRemaining === 0) {
          state.streamBytesRemaining = null;
          const hit = await flushObjStm(state);
          if (hit) return hit;
          state.mode = 'objects';
          state.lex = freshLex(end);
          state.regionStart = end;
          state.cursor = end;
          continue;
        }
      }
      if (atEof && state.streamBytesRemaining > 0) {
        if (state.inObjStm) {
          state.inObjStm = false;
          state.objStmInput = [];
          state.objStmInputBytes = 0;
          state.undecompressed++;
        }
        state.streamBytesRemaining = null;
      }
      return null;
    }

    // --- stream mode without a direct /Length: skip the body, capturing object streams ---
    const endAt = state.pending.indexOf(END_STREAM_KEYWORD, state.cursor, 'latin1');

    if (endAt === -1) {
      const consumableEnd = atEof
        ? state.pending.length
        : Math.max(state.regionStart, state.pending.length - (END_STREAM_KEYWORD.length - 1));

      if (consumableEnd > state.regionStart) {
        if (state.inObjStm) {
          collectObjStm(state, state.pending.subarray(state.regionStart, consumableEnd));
        }
        state.regionStart = consumableEnd;
      }
      state.cursor = state.regionStart;

      if (atEof) {
        const hit = await flushObjStm(state);
        if (hit) return hit;
        state.mode = 'objects';
      }
      return null;
    }

    if (state.inObjStm) {
      collectObjStm(state, state.pending.subarray(state.regionStart, endAt));
    }
    const hit = await flushObjStm(state);
    if (hit) return hit;

    state.mode = 'objects';
    state.regionStart = endAt + END_STREAM_KEYWORD.length;
    state.cursor = state.regionStart;
    state.lex = freshLex(state.regionStart);
  }
}

/**
 * Match the object-definition region `[regionStart, end)`, note `/Encrypt`, and record whether its
 * dictionary declares `/ObjStm` so the stream that follows is inflated.
 */
function scanObjectRegion(state: ScanState, end: number): PdfActiveContentScan | null {
  if (end <= state.regionStart) return null;

  const text = state.pending.toString('latin1', state.regionStart, end);
  const stripped = stripPdfComments(text);
  const decoded = decodePdfNames(stripped);
  const rule = matchStrippedObjectRules(stripped, decoded);
  if (rule) return blocked(rule, 'an object definition');
  if (!state.encrypted && /\/Encrypt\b/.test(decoded)) state.encrypted = true;
  updateDictionaryState(state, decoded);
  return null;
}

function matchStrippedObjectRules(stripped: string, decoded: string): ActiveContentRule | null {
  for (const rule of ACTIVE_CONTENT_RULES) {
    if (rule.pattern.test(stripped) || (decoded !== stripped && rule.pattern.test(decoded))) {
      return rule;
    }
  }
  return null;
}

/** Accumulate compressed object-stream bytes, up to the input cap. */
function collectObjStm(state: ScanState, bytes: Buffer) {
  if (state.objStmOverflowed || bytes.length === 0) return;
  if (state.objStmInputBytes + bytes.length > MAX_OBJSTM_INPUT_BYTES) {
    state.objStmOverflowed = true;
    state.objStmInput = [];
    state.objStmInputBytes = 0;
    return;
  }
  state.objStmInput.push(Buffer.from(bytes));
  state.objStmInputBytes += bytes.length;
}

/** Inflate and scan the object stream just finished, then reset its buffers. */
async function flushObjStm(state: ScanState): Promise<PdfActiveContentScan | null> {
  if (!state.inObjStm) return null;

  const overflowed = state.objStmOverflowed;
  const input = state.objStmInputBytes > 0 ? Buffer.concat(state.objStmInput) : Buffer.alloc(0);

  state.inObjStm = false;
  state.objStmInput = [];
  state.objStmInputBytes = 0;
  state.objStmOverflowed = false;

  const budgetSpent =
    state.objStmInflated >= MAX_OBJECT_STREAMS_INFLATED ||
    state.totalInflated >= MAX_TOTAL_INFLATED_BYTES;

  if (overflowed || budgetSpent) {
    state.undecompressed++;
    return null;
  }
  if (input.length === 0) return null;

  state.objStmInflated++;
  const inflated = await tryInflate(input);
  if (!inflated) {
    state.undecompressed++;
    return null;
  }

  state.totalInflated += inflated.length;
  const rule = matchRule(inflated.toString('latin1'));
  return rule ? blocked(rule, 'a compressed object stream') : null;
}
