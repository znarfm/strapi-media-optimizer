import { afterAll, describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { scanPdfActiveContent } from '../src/middlewares/pdf-active-content';
import { inspectPdfUpload } from '../src/middlewares/pdf-validation';
import { processUploadFileList } from '../src/middlewares/upload-transform-helpers';
import { DEFAULT_ALLOWED_EXTENSIONS } from '../src/middlewares/file-type-policy';
import { createFileFactory } from './fixtures';

/**
 * The scanner reads the file in 1MB chunks rather than buffering it, which introduces failure modes
 * a whole-file walk could not have: a pattern straddling a chunk boundary, a keyword split across
 * two reads, and an object stream spanning several chunks. Those are the cases here.
 */

/** Must match CHUNK_BYTES in pdf-active-content.ts for the boundary cases to mean anything. */
const CHUNK = 1024 * 1024;

const files = createFileFactory();
afterAll(() => files.cleanup());

const HEADER = '%PDF-1.7\n';
const TRAILER = 'trailer\n<< /Root 1 0 R >>\n%%EOF\n';
const CLEAN_OBJ = '2 0 obj\n<< /Type /Page /MediaBox [0 0 612 792] >>\nendobj\n';
const JS_ACTION = '3 0 obj\n<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>\nendobj\n';
const LAUNCH_ACTION = '3 0 obj\n<< /Type /Action /S /Launch /F (calc.exe) >>\nendobj\n';
/** `#61` is `a`, so a viewer reads this as /JavaScript. */
const HEX_ESCAPED_JS = '3 0 obj\n<< /Type /Action /S /J#61vaScript /JS (x) >>\nendobj\n';
/** Page content that merely mentions the keyword — a security whitepaper, say. */
const PROSE_ABOUT_JS =
  '4 0 obj\n<< /Length 44 >>\nstream\nBT (This guide covers /JavaScript) Tj ET\nendstream\nendobj\n';

/** A skippable, non-object stream of `bytes` length — where the bulk of a real PDF lives. */
function fillerStream(bytes: number): string {
  return `5 0 obj\n<< /Length ${bytes} >>\nstream\n${'A'.repeat(bytes)}\nendstream\nendobj\n`;
}

/** A Flate-compressed /ObjStm whose inflated payload carries the action. */
function objectStreamWithJs(padding = ''): Buffer {
  const inner = '6 0 obj\n<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>\nendobj\n';
  const deflated = deflateSync(Buffer.from(inner, 'latin1'));
  return Buffer.concat([
    Buffer.from(
      `7 0 obj\n<< /Type /ObjStm ${padding} /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`,
      'latin1'
    ),
    deflated,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
}

/** Stored-block zlib keeps the inner bytes literal, including a fake `endstream`. */
function objectStreamWithLiteralEndstream(): Buffer {
  const inner =
    '6 0 obj\n<< /Type /Action /S /JavaScript /JS (app.alert(1)) /Note (endstream) >>\nendobj\n';
  const deflated = deflateSync(Buffer.from(inner, 'latin1'), { level: 0 });
  return Buffer.concat([
    Buffer.from(
      `7 0 obj\n<< /Type /ObjStm /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`,
      'latin1'
    ),
    deflated,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
}

function pdf(...parts: Array<string | Buffer>) {
  const buf = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, 'latin1'))));
  return files.make('doc.pdf', 'application/pdf', buf);
}

describe('PDF structural validation', () => {
  it('accepts a well-formed PDF', async () => {
    expect((await inspectPdfUpload(pdf(HEADER, CLEAN_OBJ, TRAILER))).outcome).toBe('valid');
  });

  it('accepts a PDF sent as octet-stream', async () => {
    const file = files.make(
      'doc.pdf',
      'application/octet-stream',
      Buffer.from(HEADER + CLEAN_OBJ + TRAILER)
    );
    expect((await inspectPdfUpload(file)).outcome).toBe('valid');
  });

  it('rejects a truncated PDF with no trailer', async () => {
    const r = await inspectPdfUpload(pdf(HEADER, CLEAN_OBJ));
    expect(r.outcome).toBe('invalid');
  });

  it('rejects a file claiming .pdf that is not one', async () => {
    const r = await inspectPdfUpload(
      files.make('doc.pdf', 'application/pdf', Buffer.from('not a pdf at all'))
    );
    expect(r.outcome).toBe('invalid');
  });

  it('applies no size limit of its own', async () => {
    const big = await inspectPdfUpload(pdf(HEADER, CLEAN_OBJ, fillerStream(3 * CHUNK), TRAILER));
    expect(big.outcome).toBe('valid');
  });
});

describe('PDF active content', () => {
  it.each([
    ['a JavaScript action', JS_ACTION],
    ['a /Launch action', LAUNCH_ACTION],
    ['a hex-escaped JavaScript action', HEX_ESCAPED_JS],
  ])('blocks %s', async (_label, obj) => {
    const r = await scanPdfActiveContent(pdf(HEADER, obj, TRAILER));
    expect(r.outcome).toBe('blocked');
  });

  it('blocks a JavaScript action hidden in a compressed object stream', async () => {
    const r = await scanPdfActiveContent(pdf(HEADER, CLEAN_OBJ, objectStreamWithJs(), TRAILER));
    expect(r.outcome).toBe('blocked');
    if (r.outcome !== 'blocked') throw new Error(`expected blocked, got ${r.outcome}`);
    expect(r.diagnostic).toMatch(/compressed object stream/);
  });

  it('treats PDF comments as whitespace between active-content tokens', async () => {
    const commented =
      '3 0 obj\n<< /Type /Action /S %x\n /JavaScript /JS %y\n (app.alert(1)) >>\nendobj\n';
    const r = await scanPdfActiveContent(pdf(HEADER, CLEAN_OBJ, commented, TRAILER));
    expect(r.outcome).toBe('blocked');
  });

  it('ignores a stream-looking literal string inside an object', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, '1 0 obj\n<< /S ( stream\n) >>\nendobj\n', JS_ACTION, TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  it('finds /ObjStm in a padded dictionary beyond the old lookback window', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, objectStreamWithJs(' '.repeat(6000)), TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  it('keeps /ObjStm state across pending-region truncation', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, objectStreamWithJs(' '.repeat(8 * CHUNK + 1024)), TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  it('does not treat % inside a literal string as a line comment before stream', async () => {
    const inner = '6 0 obj\n<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>\nendobj\n';
    const deflated = deflateSync(Buffer.from(inner, 'latin1'));
    const stream = Buffer.concat([
      Buffer.from(
        `7 0 obj\n<< /Title (100% done) /Type /ObjStm /Filter /FlateDecode /Length ${deflated.length} >>\nstream\n`,
        'latin1'
      ),
      deflated,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    ]);
    const r = await scanPdfActiveContent(pdf(HEADER, CLEAN_OBJ, stream, TRAILER));
    expect(r.outcome).toBe('blocked');
  });

  it('uses /Length so a literal endstream inside stream data does not truncate the scan', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, objectStreamWithLiteralEndstream(), TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  it('keeps comment state across buffer compaction on a very long line', async () => {
    const longComment = '%' + 'A'.repeat(8 * CHUNK + 1024) + ' stream\n';
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, '2 0 obj\n' + longComment, JS_ACTION, '\nendstream\n', TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  it('stays linear on many non-keyword stream tokens on one line', async () => {
    const payload =
      '%PDF-1.7\n2 0 obj\n<< >>\n' + ' stream'.repeat(80_000) + '\nendobj\ntrailer\n%%EOF\n';
    const started = Date.now();
    const r = await scanPdfActiveContent(
      files.make('many-tokens.pdf', 'application/pdf', Buffer.from(payload, 'latin1'))
    );
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.outcome).toBe('clean');
  });

  it('rejects an inconclusive active-content scan when blocking is enabled', async () => {
    const settings = {
      defaultChoice: 'global' as const,
      defaultMode: 'webp' as const,
      webpQuality: 82,
      jpegQuality: 80,
      pngCompressionLevel: 9,
      webpConversionEnabled: true,
      pdfValidationEnabled: true,
      maxSvgSizeMb: 5,
      blockPdfActiveContent: true,
      fileTypePolicyEnabled: true,
      allowedFileExtensions: [...DEFAULT_ALLOWED_EXTENSIONS],
      blockMultipleExtensions: true,
      randomizeStoredFilenames: false,
    };
    const fakeStrapi = {
      plugin: (name: string) =>
        name === 'media-optimizer'
          ? {
              service: (service: string) =>
                service === 'settings' ? { get: async () => settings } : {},
            }
          : undefined,
      log: { warn: () => undefined, error: () => undefined, info: () => undefined },
    } as never;
    const encrypted = pdf(HEADER, CLEAN_OBJ, '8 0 obj\n<< /Encrypt 9 0 R >>\nendobj\n', TRAILER);
    await expect(
      processUploadFileList(encrypted, { request: { body: {} } }, fakeStrapi)
    ).rejects.toThrow(/active-content/i);
  });

  it('leaves a clean PDF alone', async () => {
    expect((await scanPdfActiveContent(pdf(HEADER, CLEAN_OBJ, TRAILER))).outcome).toBe('clean');
  });

  it('does not flag page content that merely discusses /JavaScript', async () => {
    const r = await scanPdfActiveContent(pdf(HEADER, CLEAN_OBJ, PROSE_ABOUT_JS, TRAILER));
    expect(r.outcome).toBe('clean');
  });

  it('reports encrypted PDFs as inconclusive rather than clean', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, '8 0 obj\n<< /Encrypt 9 0 R >>\nendobj\n', TRAILER)
    );
    expect(r.outcome).toBe('inconclusive');
  });

  /**
   * The payload is positioned so it straddles the 1MB read boundary. A carry-over bug would let it
   * through silently, which is the worst possible failure for this check.
   */
  it.each([0, 1, 5, 12, 30])(
    'blocks a JavaScript action %i bytes before a chunk boundary',
    async (offset) => {
      const fixed = HEADER.length + CLEAN_OBJ.length;
      const overhead = '5 0 obj\n<< /Length  >>\nstream\n\nendstream\nendobj\n'.length + 7;
      const fillerBody = CHUNK - offset - fixed - overhead;
      expect(fillerBody).toBeGreaterThan(0);
      const r = await scanPdfActiveContent(
        pdf(HEADER, CLEAN_OBJ, fillerStream(fillerBody), JS_ACTION, TRAILER)
      );
      expect(r.outcome).toBe('blocked');
    }
  );

  it('blocks a JavaScript action after a stream body spanning several chunks', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, fillerStream(3 * CHUNK + 137), JS_ACTION, TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  /**
   * The previous implementation buffered the whole file and gave up above 64MB — and giving up meant
   * *storing* the file. Size must never again be a reason the check stops applying.
   */
  it('scans a PDF larger than the old 64MB ceiling', async () => {
    const r = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, fillerStream(70 * CHUNK), JS_ACTION, TRAILER)
    );
    expect(r.outcome).toBe('blocked');
  });

  it('keeps a large clean PDF clean', async () => {
    const r = await scanPdfActiveContent(pdf(HEADER, CLEAN_OBJ, fillerStream(70 * CHUNK), TRAILER));
    expect(r.outcome).toBe('clean');
  });

  /**
   * ~30k tiny streams fit in a megabyte. Re-scanning the buffer from the start on each one is
   * O(bytes squared) — a hang rather than a slowdown — which is why the pass advances a cursor.
   */
  it('stays linear across tens of thousands of streams', async () => {
    const parts: string[] = [HEADER, CLEAN_OBJ];
    for (let i = 0; i < 40_000; i++) parts.push(fillerStream(4));
    parts.push(JS_ACTION, TRAILER);

    const started = Date.now();
    const r = await scanPdfActiveContent(pdf(...parts));
    const elapsed = Date.now() - started;

    expect(r.outcome).toBe('blocked');
    expect(elapsed).toBeLessThan(10_000);
  });

  it('does not let a comment or non-keyword stream substring hide subsequent JavaScript', async () => {
    const withComment = await scanPdfActiveContent(pdf(HEADER, '% stream\n', JS_ACTION, TRAILER));
    expect(withComment.outcome).toBe('blocked');

    const withIdentifier = await scanPdfActiveContent(
      pdf(HEADER, '1 0 obj << /Font /Bitstream /Note (upstream) >> endobj\n', JS_ACTION, TRAILER)
    );
    expect(withIdentifier.outcome).toBe('blocked');
  });

  it('detects hex-escaped /ObjStm and /Encrypt names', async () => {
    const compressed = deflateSync(Buffer.from('2 0 << /S /JavaScript /JS (app.alert(1)) >>'));
    const hexObjStm = Buffer.concat([
      Buffer.from(
        `3 0 obj << /Type /#4fbjStm /N 1 /First 4 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
        'latin1'
      ),
      compressed,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    ]);
    const rObjStm = await scanPdfActiveContent(pdf(HEADER, hexObjStm, TRAILER));
    expect(rObjStm.outcome).toBe('blocked');

    const rEncrypt = await scanPdfActiveContent(
      pdf(HEADER, CLEAN_OBJ, 'trailer << /#45ncrypt 9 0 R >>\n%%EOF\n')
    );
    expect(rEncrypt.outcome).toBe('inconclusive');
  });
});
