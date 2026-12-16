import { decodeSvgText, startsWithSvgElement } from './svg-text';
import { readHeadBytes, readWholeUpload, resolveUploadSize, type UploadFile } from './upload-file';

/**
 * Content security scanning for SVG uploads.
 *
 * An SVG is an XML document the browser executes, so an upload that merely *looks* like an
 * image can carry script. Every rule below is matched against the raw text **and** against an
 * entity-decoded copy, so `&#106;avascript:` cannot smuggle a payload past a literal match.
 */

/**
 * Fallback cap, used when no limit is passed.
 *
 * SVG is the one type that keeps a plugin-side size limit. The rules below match against the whole
 * decoded document, and doing that correctly across chunk boundaries — with entity decoding and
 * UTF-16 in play — is not something to attempt for a format that has no business being large. A
 * multi-megabyte SVG is machine-generated junk or an attack, so the cap costs nothing real.
 */
const DEFAULT_MAX_SVG_FILE_SIZE = 5 * 1024 * 1024;

/** MIME types treated as SVG by `isSvgFile`. */
export const SVG_MIME_TYPES = ['image/svg+xml', 'application/svg+xml', 'text/svg+xml'];

/** gzip magic — a `.svgz` is still executed by the browser but defeats text scanning. */
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

/** Bytes inspected when sniffing an undeclared SVG. */
const SNIFF_BYTES = 1024;

type SvgRule = {
  pattern?: RegExp;
  check?: (text: string) => boolean;
  reason: string;
};

/** Full XML NCName prefix, including underscore, dot and non-ASCII letters. */
const XML_PREFIX_SOURCE = String.raw`[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_.\-\u00B7\u00C0-\uFFFF]*:`;
const qname = (local: string) =>
  new RegExp(String.raw`<\s*(?:${XML_PREFIX_SOURCE})?${local}\b`, 'i');

const isXmlSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isXmlNameChar = (c: number) =>
  (c >= 0x41 && c <= 0x5a) ||
  (c >= 0x61 && c <= 0x7a) ||
  (c >= 0x30 && c <= 0x39) ||
  c === 0x5f ||
  c === 0x2d ||
  c === 0x2e ||
  c === 0x3a ||
  c >= 0x80;

/**
 * Linear scan for `<use>` elements with an external href. The previous regex restarted a lazy
 * `[^>]*?` at every `<use` token and scanned to EOF when no `>` followed, which was quadratic.
 */
function hasExternalUseReference(text: string): boolean {
  let pos = 0;
  while ((pos = text.indexOf('<', pos)) !== -1) {
    let i = pos + 1;
    while (i < text.length && isXmlSpace(text.charCodeAt(i))) i++;
    if (i >= text.length) return false;
    if (text[i] === '!' || text[i] === '?' || text[i] === '/') {
      pos = i + 1;
      continue;
    }
    const nameStart = i;
    while (i < text.length && isXmlNameChar(text.charCodeAt(i))) i++;
    if (i === nameStart) {
      pos = i + 1;
      continue;
    }
    const qnameText = text.slice(nameStart, i);
    const localName = qnameText.slice(qnameText.lastIndexOf(':') + 1).toLowerCase();
    if (localName !== 'use') {
      pos = i;
      continue;
    }
    const end = text.indexOf('>', i);
    if (end === -1) return false;
    const tag = text.slice(i, end);
    const href = /\b(?:[A-Za-z_][A-Za-z0-9_.-]*:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
    let match: RegExpExecArray | null;
    while ((match = href.exec(tag))) {
      const value = match[1] ?? match[2] ?? match[3] ?? '';
      if (value !== '' && !value.startsWith('#')) return true;
    }
    pos = end + 1;
  }
  return false;
}

const SVG_RULES: SvgRule[] = [
  { pattern: qname('script'), reason: 'a script element' },
  {
    pattern: qname(
      '(?:iframe|object|embed|applet|frame|frameset|foreignObject|handler|audio|video)'
    ),
    reason: 'an embedded-content element',
  },
  {
    pattern: qname('(?:animate|animateTransform|animateMotion|set)'),
    reason: 'a SMIL animation element (can rewrite attributes at runtime)',
  },
  { pattern: qname('(?:link|meta|base)'), reason: 'an external-resource element' },
  { pattern: /<\?xml-stylesheet/i, reason: 'an XML stylesheet processing instruction' },
  { pattern: /<!ENTITY/i, reason: 'a DTD entity declaration (XXE risk)' },

  // Any attribute whose name starts with "on" is an event handler; SVG has no benign ones.
  { pattern: /\son[a-z]+\s*=/i, reason: 'an inline event handler attribute' },

  // Interleaved whitespace defeats a literal "javascript:" match.
  {
    pattern: /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i,
    reason: 'a javascript: URL',
  },
  { pattern: /\b(?:vbscript|livescript|mocha)\s*:/i, reason: 'a scripting URL' },

  // `data:image/png;base64,…` is legitimate and common, so only executable payloads are refused.
  {
    pattern:
      /data\s*:\s*(?:text\/html|application\/(?:javascript|ecmascript|xhtml\+xml)|image\/svg\+xml)/i,
    reason: 'a data: URL carrying executable content',
  },

  { pattern: /@import\b/i, reason: 'a CSS @import' },
  { pattern: /expression\s*\(/i, reason: 'a CSS expression()' },
  { pattern: /-moz-binding/i, reason: 'a -moz-binding CSS rule' },

  // Internal references start with "#"; anything else pulls in an external document.
  {
    check: hasExternalUseReference,
    reason: 'a use element referencing an external document',
  },
];

export type SvgValidationResult =
  | { outcome: 'valid' }
  | { outcome: 'invalid'; errorMessage: string };

/** An SVG is claimed when either the client-sent mime type or the filename says so. */
export function isSvgFile(file: UploadFile): boolean {
  const mime = (file.mimetype || '').toLowerCase().trim();
  if (SVG_MIME_TYPES.includes(mime)) return true;
  const name = (file.originalFilename || '').toLowerCase();
  return name.endsWith('.svg') || name.endsWith('.svgz');
}

function codePointToChar(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/**
 * Resolve XML/HTML entities so encoded payloads are scanned in their decoded form.
 * `&amp;` is resolved last so `&amp;#106;` does not decode into a live character.
 */
function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => codePointToChar(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_m, dec: string) => codePointToChar(parseInt(dec, 10)))
    .replace(/&lt;?/gi, '<')
    .replace(/&gt;?/gi, '>')
    .replace(/&quot;?/gi, '"')
    .replace(/&apos;?/gi, "'")
    .replace(/&colon;?/gi, ':')
    .replace(/&NewLine;?/gi, '\n')
    .replace(/&Tab;?/gi, '\t')
    .replace(/&amp;?/gi, '&');
}

/**
 * True when the file *is* an SVG document — i.e. `<svg>` is its root element — regardless of the
 * extension it was uploaded under. Catches an SVG renamed `.txt` without misclassifying an HTML
 * page or Markdown note that merely embeds an inline SVG example.
 */
export async function hasSvgSignature(file: UploadFile): Promise<boolean> {
  try {
    const head = await readHeadBytes(file, SNIFF_BYTES);
    return startsWithSvgElement(decodeSvgText(head).text);
  } catch {
    return false;
  }
}

export async function validateSvgFile(
  file: UploadFile,
  maxSizeBytes: number = DEFAULT_MAX_SVG_FILE_SIZE
): Promise<SvgValidationResult> {
  try {
    const limit = maxSizeBytes > 0 ? maxSizeBytes : DEFAULT_MAX_SVG_FILE_SIZE;
    const size = await resolveUploadSize(file);

    if (size === 0) {
      return { outcome: 'invalid', errorMessage: 'SVG file is empty.' };
    }
    if (size > limit) {
      const mb = limit / (1024 * 1024);
      return {
        outcome: 'invalid',
        errorMessage: `SVG file is too large. Maximum is ${Number.isInteger(mb) ? mb : mb.toFixed(1)}MB.`,
      };
    }

    // Bounded by the limit above, so reading every byte is safe here.
    const raw = await readWholeUpload(file);

    // A gzipped SVG renders in the browser but reads as binary noise here, so pattern
    // scanning would pass it blind. Refuse rather than accept something unscannable.
    if (raw.subarray(0, GZIP_MAGIC.length).equals(GZIP_MAGIC)) {
      return {
        outcome: 'invalid',
        errorMessage:
          'Compressed SVG (.svgz) uploads are not accepted — upload an uncompressed .svg instead.',
      };
    }

    const { text, encoding } = decodeSvgText(raw);

    // No <svg> element in the decoded text means one of two things: the file is not an SVG at all,
    // or it uses an encoding we did not interpret the way a browser would. Both are refusals —
    // scanning gibberish and calling it clean is the one outcome that must not happen.
    //
    // The message covers both because this branch cannot tell them apart, and because it is now
    // reachable by ordinary non-SVG XML: `application/xml` is an accepted detection for `.svg`, so
    // an XML file wearing that extension gets here rather than being stopped by the type gate.
    if (
      !/<\s*(?:[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_.\-\u00B7\u00C0-\uFFFF]*:)?svg[\s>/]/i.test(text)
    ) {
      return {
        outcome: 'invalid',
        errorMessage: `SVG rejected: no svg element was found. The file is not an SVG, or uses a text encoding that cannot be read (decoded as ${encoding}).`,
      };
    }

    const candidates = [text, decodeEntities(text)];

    for (const rule of SVG_RULES) {
      const matched = rule.pattern
        ? candidates.some((candidate) => rule.pattern!.test(candidate))
        : candidates.some((candidate) => rule.check!(candidate));
      if (matched) {
        return {
          outcome: 'invalid',
          errorMessage: `SVG rejected: it contains ${rule.reason}.`,
        };
      }
    }

    return { outcome: 'valid' };
  } catch {
    return { outcome: 'invalid', errorMessage: 'Unable to validate SVG.' };
  }
}
