import type { Core } from '@strapi/strapi';
import { lookup } from 'node:dns/promises';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as path from 'node:path';
import { FILE_MODEL_UID, PLUGIN_NAME } from '../constants';
import { resolveUploadLimit } from '../middlewares/upload-size';
import { getSharp } from '../host-sharp';

const CONVERTIBLE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/bmp',
  'image/tiff',
  'image/x-tiff',
  'image/heic',
  'image/heif',
  'image/x-heic',
]);

const REMOTE_FETCH_TIMEOUT_MS = 30_000;
const MAX_REMOTE_REDIRECTS = 5;
const SHARP_LIMIT_INPUT_PIXELS = 100_000_000;

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function ipv6ToBytes(address: string): number[] | null {
  const input = address.toLowerCase();
  if (input.includes('%')) return null;
  const parts = input.split('::');
  if (parts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const segments = side.split(':');
    const groups: number[] = [];
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment.includes('.')) {
        if (i !== segments.length - 1) return null;
        const octets = segment.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(segment)) return null;
        groups.push(parseInt(segment, 16));
      }
    }
    return groups;
  };

  if (parts.length === 2) {
    const left = parseSide(parts[0]);
    const right = parseSide(parts[1]);
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    const groups = [...left, ...Array.from({ length: missing }, () => 0), ...right];
    return groups.flatMap((g) => [(g >> 8) & 0xff, g & 0xff]);
  }

  const groups = parseSide(input);
  if (!groups || groups.length !== 8) return null;
  return groups.flatMap((g) => [(g >> 8) & 0xff, g & 0xff]);
}

function isPrivateOrReservedIp(address: string): boolean {
  if (net.isIPv4(address)) return isPrivateIPv4(address);
  if (!net.isIPv6(address)) return true;
  const bytes = ipv6ToBytes(address);
  if (!bytes) return true;

  const leadingZeroBytes = (count: number) => bytes.slice(0, count).every((b) => b === 0);
  if (leadingZeroBytes(16)) return true; // ::
  if (leadingZeroBytes(15) && bytes[15] === 1) return true; // ::1

  // IPv4-mapped ::ffff:0:0/96 — URL normalizes dotted addresses to hex groups.
  if (leadingZeroBytes(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isPrivateIPv4(bytes.slice(12).join('.'));
  }
  // Deprecated IPv4-compatible ::/96.
  if (leadingZeroBytes(12)) return true;
  // Discard-only 100::/64.
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes.slice(2, 8).every((b) => b === 0))
    return true;
  // NAT64 64:ff9b::/96 embeds the destination IPv4 address in the last four bytes.
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((b) => b === 0)
  ) {
    return isPrivateIPv4(bytes.slice(12).join('.'));
  }
  // Local-use NAT64 64:ff9b:1::/48.
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x01
  ) {
    return true;
  }
  // 6to4 2002::/16 embeds the destination IPv4 address in bytes 2-5.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return isPrivateIPv4(bytes.slice(2, 6).join('.'));
  }
  // Unique local fc00::/7.
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  // Link-local fe80::/10 and deprecated site-local fec0::/10.
  if (bytes[0] === 0xfe && (bytes[1] & 0x80) === 0x80) return true;
  // Multicast ff00::/8.
  if (bytes[0] === 0xff) return true;
  // Documentation 2001:db8::/32, Teredo 2001:0::/32, and ORCHID/ORCHIDv2 2001:10::/28, 2001:20::/28.
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
    if (bytes[2] === 0x00 && bytes[3] === 0x00) return true;
    if (bytes[2] === 0x00 && ((bytes[3] & 0xf0) === 0x10 || (bytes[3] & 0xf0) === 0x20)) {
      return true;
    }
  }
  return false;
}

function stripIpv6Brackets(host: string): string {
  return host.replace(/^\[|\]$/g, '');
}

export type SafeRemoteTarget = {
  url: URL;
  address: string;
  family: 4 | 6;
};

/**
 * Validate a URL and resolve the exact address the request must connect to. Pinning the resolved
 * address later prevents DNS rebinding from swapping in a private address between the check and
 * the connection.
 */
export async function resolveSafeRemoteUrl(rawUrl: string): Promise<SafeRemoteTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid remote URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https remote URLs are supported');
  }
  if (url.username || url.password) {
    throw new Error('Remote URL credentials are not allowed');
  }
  const host = stripIpv6Brackets(url.hostname).toLowerCase();
  if (!host) throw new Error('Remote URL has no host');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Remote URL resolves to a private or internal address');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Remote URL resolves to a private or internal address');
    }
    return { url, address: host, family: net.isIPv6(host) ? 6 : 4 };
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error('Could not resolve remote URL host');
  }
  if (addresses.length === 0) throw new Error('Could not resolve remote URL host');
  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Remote URL resolves to a private or internal address');
    }
  }
  const chosen = addresses[0];
  return {
    url,
    address: chosen.address,
    family: net.isIPv6(chosen.address) ? 6 : 4,
  };
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  const target = await resolveSafeRemoteUrl(rawUrl);
  return target.url;
}

function pinnedLookup(target: SafeRemoteTarget) {
  return (_hostname: string, options: unknown, callback: unknown) => {
    let resolveCallback = callback as (...args: unknown[]) => void;
    let lookupOptions = options;
    if (typeof options === 'function') {
      resolveCallback = options as (...args: unknown[]) => void;
      lookupOptions = {};
    }
    const all =
      typeof lookupOptions === 'object' &&
      lookupOptions !== null &&
      Boolean((lookupOptions as { all?: boolean }).all);
    if (all) {
      resolveCallback(null, [{ address: target.address, family: target.family }]);
    } else {
      resolveCallback(null, target.address, target.family);
    }
  };
}

function requestTarget(
  target: SafeRemoteTarget,
  signal: AbortSignal
): Promise<http.IncomingMessage> {
  const { url } = target;
  const mod = url.protocol === 'https:' ? https : http;
  const hostname = stripIpv6Brackets(url.hostname);
  const requestOptions: Record<string, unknown> = {
    protocol: url.protocol,
    hostname,
    port: url.port ? Number(url.port) : undefined,
    path: `${url.pathname}${url.search}`,
    method: 'GET',
    headers: { Host: url.host, Accept: '*/*' },
    lookup: pinnedLookup(target),
    signal,
  };
  if (url.protocol === 'https:' && !net.isIP(hostname)) {
    requestOptions.servername = hostname;
  }
  return new Promise((resolve, reject) => {
    const req = (mod.request as (...args: any[]) => http.ClientRequest)(
      requestOptions,
      (res: http.IncomingMessage) => resolve(res)
    );
    req.on('error', reject);
    req.end();
  });
}

export async function downloadRemoteBuffer(url: string, maxBytes: number): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);
  try {
    let target = await resolveSafeRemoteUrl(url);
    let redirectsLeft = MAX_REMOTE_REDIRECTS;

    for (;;) {
      const resp = await requestTarget(target, controller.signal);
      const status = resp.statusCode ?? 0;

      if ([301, 302, 303, 307, 308].includes(status)) {
        const rawLocation = resp.headers.location;
        const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
        resp.resume();
        if (!location) throw new Error('Remote redirect had no location');
        if (redirectsLeft <= 0) throw new Error('Too many remote redirects');
        redirectsLeft--;
        target = await resolveSafeRemoteUrl(new URL(location, target.url).toString());
        continue;
      }

      if (status < 200 || status >= 300) {
        resp.resume();
        throw new Error(`HTTP ${status} fetching file`);
      }

      const rawDeclared = resp.headers['content-length'];
      const declared = Number(Array.isArray(rawDeclared) ? rawDeclared[0] : rawDeclared);
      if (Number.isFinite(declared) && declared > maxBytes) {
        resp.resume();
        throw new Error('Remote file exceeds maximum allowed size');
      }

      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of resp) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        total += buf.length;
        if (total > maxBytes) {
          resp.destroy();
          throw new Error('Remote file exceeds maximum allowed size');
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks, total);
    }
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Remote file fetch timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function readSafeLocalBuffer(
  url: string,
  publicDir: string,
  maxBytes: number
): Promise<Buffer> {
  const uploadsRoot = path.resolve(publicDir, 'uploads');
  const trimmed = url.startsWith('/') ? url.slice(1) : url;
  if (!trimmed.startsWith('uploads/')) {
    throw new Error('Invalid local file path');
  }
  const rel = trimmed.slice('uploads/'.length);
  const candidate = path.resolve(uploadsRoot, rel);
  if (!candidate.startsWith(uploadsRoot + path.sep)) {
    throw new Error('Invalid local file path');
  }
  const linkStat = await fs.promises.lstat(candidate);
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new Error('Invalid local file path');
  }
  const [realRoot, realTarget] = await Promise.all([
    fs.promises.realpath(uploadsRoot),
    fs.promises.realpath(candidate),
  ]);
  if (!realTarget.startsWith(realRoot + path.sep)) {
    throw new Error('Invalid local file path');
  }
  if (linkStat.size > maxBytes) {
    throw new Error('Local file exceeds maximum allowed size');
  }
  return fs.promises.readFile(realTarget);
}

async function downloadBuffer(
  url: string,
  publicDir: string,
  maxRemoteBytes: number
): Promise<Buffer> {
  if (/^https?:\/\//i.test(url)) {
    return downloadRemoteBuffer(url, maxRemoteBytes);
  }
  return readSafeLocalBuffer(url, publicDir, maxRemoteBytes);
}

async function isAnimatedGifBuffer(strapi: Core.Strapi, buffer: Buffer): Promise<boolean> {
  const metadata = await getSharp(strapi)(buffer, {
    failOn: 'error',
    limitInputPixels: SHARP_LIMIT_INPUT_PIXELS,
  }).metadata();
  return metadata.format === 'gif' && (metadata.pages ?? 1) > 1;
}

async function toWebPBuffer(
  strapi: Core.Strapi,
  buffer: Buffer,
  quality: number,
  lossless = false
): Promise<Buffer> {
  const pipeline = getSharp(strapi)(buffer, {
    failOn: 'error',
    animated: true,
    limitInputPixels: SHARP_LIMIT_INPUT_PIXELS,
  })
    .rotate()
    .keepIccProfile();
  return lossless
    ? pipeline.webp({ lossless: true }).toBuffer()
    : pipeline.webp({ quality }).toBuffer();
}

function swapToWebpName(name: string): string {
  return name.replace(/\.[^.]+$/, '') + '.webp';
}

let batchConversionRunning = false;

export default ({ strapi }: { strapi: Core.Strapi }) => {
  function getPublicDir(): string {
    const dirs = (strapi as any).dirs as { static?: { public?: string } } | undefined;
    return dirs?.static?.public ?? path.join(process.cwd(), 'public');
  }

  function getProvider(): { upload: (f: any) => Promise<void>; delete: (f: any) => Promise<void> } {
    return (strapi.plugin('upload') as any)?.provider;
  }

  const db = () => strapi.db.query(FILE_MODEL_UID) as any;

  return {
    async getStats() {
      const [totalRes, webpRes, needRes] = await Promise.all([
        db().findPage({ page: 1, pageSize: 1, select: ['id'] }),
        db().findPage({ page: 1, pageSize: 1, select: ['id'], where: { mime: 'image/webp' } }),
        db().findPage({
          page: 1,
          pageSize: 1,
          select: ['id'],
          where: { mime: { $in: [...CONVERTIBLE_MIMES] } },
        }),
      ]);
      return {
        total: totalRes.pagination.total as number,
        alreadyWebP: webpRes.pagination.total as number,
        needsConversion: needRes.pagination.total as number,
      };
    },

    async listConvertibleFiles(
      page: number,
      pageSize: number,
      search?: string,
      mimeFilter?: string
    ) {
      const where: Record<string, unknown> =
        mimeFilter && CONVERTIBLE_MIMES.has(mimeFilter)
          ? { mime: mimeFilter }
          : { mime: { $in: [...CONVERTIBLE_MIMES] } };
      if (search?.trim()) where.name = { $containsi: search.trim() };

      const result = await db().findPage({
        select: ['id', 'name', 'url', 'mime', 'size', 'ext', 'hash', 'formats'],
        where,
        orderBy: { id: 'asc' },
        page,
        pageSize,
      });

      return {
        files: result.results as unknown[],
        total: result.pagination.total as number,
        page: result.pagination.page as number,
        pageSize: result.pagination.pageSize as number,
        pageCount: result.pagination.pageCount as number,
      };
    },

    async convertBatch(fileIds: number[], quality: number, losslessMimes: string[] = []) {
      if (batchConversionRunning) {
        throw new Error('A bulk conversion batch is already running on this instance.');
      }
      batchConversionRunning = true;
      try {
        return await runConvertBatch(fileIds, quality, losslessMimes);
      } finally {
        batchConversionRunning = false;
      }
    },
  };

  async function runConvertBatch(fileIds: number[], quality: number, losslessMimes: string[]) {
    const provider = getProvider();
    const publicDir = getPublicDir();
    const maxRemoteBytes = resolveUploadLimit(strapi).bytes;
    const losslessSet = new Set(losslessMimes);
    let convertAnimatedGifs = false;
    try {
      const settings = await strapi.plugin(PLUGIN_NAME).service('settings').get();
      convertAnimatedGifs = Boolean(
        (settings as { convertAnimatedGifs?: boolean }).convertAnimatedGifs
      );
    } catch {
      convertAnimatedGifs = false;
    }

    const records: Array<{
      id: number;
      name: string;
      url: string;
      mime: string;
      size: number;
      ext: string;
      hash: string;
      path?: string | null;
      formats?: Record<string, any> | null;
    }> = await db().findMany({
      select: ['id', 'name', 'url', 'mime', 'size', 'ext', 'hash', 'path', 'formats'],
      where: { id: { $in: fileIds } },
    });

    let converted = 0;
    let failed = 0;
    const errors: { id: number; name: string; error: string }[] = [];
    let totalOriginalKB = 0;
    let totalNewKB = 0;

    for (const record of records) {
      if (!CONVERTIBLE_MIMES.has(record.mime)) continue;

      try {
        // Download and convert main file
        const origBuf = await downloadBuffer(record.url, publicDir, maxRemoteBytes);
        if (
          record.mime === 'image/gif' &&
          !convertAnimatedGifs &&
          (await isAnimatedGifBuffer(strapi, origBuf))
        ) {
          continue;
        }
        const isLossless = losslessSet.has(record.mime);
        const webpBuf = await toWebPBuffer(strapi, origBuf, quality, isLossless);

        const newSizeKB = Math.round((webpBuf.length / 1024) * 100) / 100;

        const newMainFile: any = {
          name: swapToWebpName(record.name),
          hash: record.hash,
          ext: '.webp',
          mime: 'image/webp',
          size: newSizeKB,
          path: record.path ?? undefined,
          buffer: webpBuf,
        };
        await provider.upload(newMainFile);
        const newUrl = newMainFile.url as string;

        // Convert format variants (thumbnail, small, medium, large, etc.)
        const newFormats: Record<string, any> = {};
        const oldFormatsToDelete: any[] = [];
        if (record.formats && typeof record.formats === 'object') {
          for (const [fmtKey, fmtVal] of Object.entries(record.formats)) {
            if (!fmtVal || typeof fmtVal !== 'object') {
              newFormats[fmtKey] = fmtVal;
              continue;
            }
            const fmt = fmtVal as any;
            try {
              const fmtBuf = await downloadBuffer(fmt.url, publicDir, maxRemoteBytes);
              const fmtWebp = await toWebPBuffer(strapi, fmtBuf, quality, isLossless);
              const newFmtFile: any = {
                name: swapToWebpName(fmt.name),
                hash: fmt.hash,
                ext: '.webp',
                mime: 'image/webp',
                size: Math.round((fmtWebp.length / 1024) * 100) / 100,
                path: fmt.path ?? undefined,
                buffer: fmtWebp,
              };
              await provider.upload(newFmtFile);
              newFormats[fmtKey] = {
                ...fmt,
                name: newFmtFile.name,
                ext: '.webp',
                mime: 'image/webp',
                size: newFmtFile.size,
                sizeInBytes: fmtWebp.length,
                url: newFmtFile.url,
                path: newFmtFile.path ?? null,
              };
              oldFormatsToDelete.push(fmt);
            } catch {
              // If a format variant fails, keep the old entry — don't abort the whole file
              newFormats[fmtKey] = fmt;
            }
          }
        }

        // Update DB before deleting old files (so the record always points at valid files)
        await strapi.db.query(FILE_MODEL_UID).update({
          where: { id: record.id },
          data: {
            name: swapToWebpName(record.name),
            ext: '.webp',
            mime: 'image/webp',
            size: Math.round((webpBuf.length / 1024) * 100) / 100,
            url: newUrl,
            formats: Object.keys(newFormats).length > 0 ? newFormats : null,
          },
        });

        // Delete old main and format files only after DB is updated
        for (const oldFmt of oldFormatsToDelete) {
          try {
            await provider.delete(oldFmt);
          } catch {}
        }
        try {
          await provider.delete({
            url: record.url,
            hash: record.hash,
            ext: record.ext,
            name: record.name,
            path: record.path ?? undefined,
          });
        } catch {}

        totalOriginalKB += record.size;
        totalNewKB += newSizeKB;
        converted++;
      } catch (err) {
        failed++;
        errors.push({
          id: record.id,
          name: record.name,
          error: err instanceof Error ? err.message : 'Conversion failed',
        });
      }
    }

    return {
      converted,
      failed,
      errors,
      originalKB: totalOriginalKB,
      newKB: totalNewKB,
      savedKB: totalOriginalKB - totalNewKB,
    };
  }
};
