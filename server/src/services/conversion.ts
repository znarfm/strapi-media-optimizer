import type { Core } from '@strapi/strapi';
import { lookup } from 'node:dns/promises';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { FILE_MODEL_UID } from '../constants';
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

function isPrivateOrReservedIp(address: string): boolean {
  if (net.isIPv4(address)) return isPrivateIPv4(address);
  if (!net.isIPv6(address)) return true;
  const normalized = address.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe80:') || normalized.startsWith('ff')) return true;
  if (normalized.startsWith('2001:db8:')) return true;
  return false;
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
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
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new Error('Remote URL has no host');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Remote URL resolves to a private or internal address');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Remote URL resolves to a private or internal address');
    }
    return url;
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
  return url;
}

export async function downloadRemoteBuffer(url: string, maxBytes: number): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);
  try {
    let safeUrl = await assertSafeRemoteUrl(url);
    let resp = await fetch(safeUrl.toString(), {
      redirect: 'manual',
      signal: controller.signal,
    });
    let redirectsLeft = MAX_REMOTE_REDIRECTS;
    while ([301, 302, 303, 307, 308].includes(resp.status)) {
      const location = resp.headers.get('location');
      if (resp.body) await resp.body.cancel().catch(() => undefined);
      if (!location) throw new Error('Remote redirect had no location');
      if (redirectsLeft <= 0) throw new Error('Too many remote redirects');
      redirectsLeft--;
      safeUrl = await assertSafeRemoteUrl(new URL(location, safeUrl).toString());
      resp = await fetch(safeUrl.toString(), {
        redirect: 'manual',
        signal: controller.signal,
      });
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching file`);

    const declared = Number(resp.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (resp.body) await resp.body.cancel().catch(() => undefined);
      throw new Error('Remote file exceeds maximum allowed size');
    }
    if (!resp.body) {
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.byteLength > maxBytes) throw new Error('Remote file exceeds maximum allowed size');
      return Buffer.from(bytes);
    }

    const reader = (resp.body as any).getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Remote file exceeds maximum allowed size');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Remote file fetch timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadBuffer(
  url: string,
  publicDir: string,
  maxRemoteBytes: number
): Promise<Buffer> {
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return downloadRemoteBuffer(url, maxRemoteBytes);
  }
  const rel = url.startsWith('/') ? url.slice(1) : url;
  const baseDir = path.resolve(publicDir);
  const targetPath = path.resolve(baseDir, rel);
  if (!targetPath.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid local file path');
  }
  return fs.promises.readFile(targetPath);
}

async function toWebPBuffer(
  strapi: Core.Strapi,
  buffer: Buffer,
  quality: number,
  lossless = false
): Promise<Buffer> {
  const pipeline = getSharp(strapi)(buffer, { failOn: 'error', animated: true }).rotate();
  return lossless
    ? pipeline.webp({ lossless: true }).toBuffer()
    : pipeline.webp({ quality }).toBuffer();
}

function swapToWebpName(name: string): string {
  return name.replace(/\.[^.]+$/, '') + '.webp';
}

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
      const provider = getProvider();
      const publicDir = getPublicDir();
      const maxRemoteBytes = resolveUploadLimit(strapi).bytes;
      const losslessSet = new Set(losslessMimes);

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
    },
  };
};
