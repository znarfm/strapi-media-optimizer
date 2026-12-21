import { stat, writeFile } from 'fs/promises';
import path from 'path';
import { getSharp } from '../host-sharp';
import type { Core } from '@strapi/strapi';
import { PLUGIN_NAME, type OptimizationMode, type OptimizationSettings } from '../constants';
import type { PluginSettings } from '../services/settings';
import {
  TYPE_SNIFF_BYTES,
  detectMimeFromBuffer,
  readHeadBytes,
  type UploadFile,
} from './upload-file';
import {
  beginRequestMetadataBatch,
  endRequestMetadataBatch,
  extractFilePreference,
  resolveFileOptimization,
  setFileInfoName,
  stripOptimizerFieldsFromFileInfo,
} from './upload-preferences';
import { UploadRejectedError } from './upload-rejection';

export type { UploadFile };

const LOG_PREFIX = `[${PLUGIN_NAME}]`;
const SHARP_LIMIT_INPUT_PIXELS = 100_000_000;

const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/bmp',
  'image/tiff',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/heif-sequence',
];

const HEIC_HEIF_EXTENSIONS = /\.(heic|heif)$/i;

function isHeicHeifExtension(filename: string) {
  return HEIC_HEIF_EXTENSIONS.test(filename);
}

/**
 * Sniff the declared type from the leading bytes. Only a few kilobytes are needed, so this must
 * never read the whole upload — a large non-image would otherwise be loaded into memory in full
 * just to discover it is not an image.
 */
async function detectMimeFromBytes(file: UploadFile): Promise<string | undefined> {
  if (!file.buffer && !file.filepath) return undefined;
  const head = await readHeadBytes(file, TYPE_SNIFF_BYTES);
  return detectMimeFromBuffer(head);
}

export async function isImageFile(file: UploadFile): Promise<boolean> {
  // SVG is never a raster-conversion candidate: it is validated and stored as SVG.
  if (IMAGE_MIME_TYPES.includes(file.mimetype)) {
    return true;
  }
  if (isHeicHeifExtension(file.originalFilename)) {
    return true;
  }
  try {
    const mime = await detectMimeFromBytes(file);
    if (!mime) return false;
    return IMAGE_MIME_TYPES.includes(mime) || mime === 'image/heic-sequence';
  } catch {
    return false;
  }
}

export function isWebPFile(file: UploadFile) {
  return file.mimetype === 'image/webp' || file.originalFilename.toLowerCase().endsWith('.webp');
}

export async function assertBufferIsWebP(file: UploadFile) {
  if ((await detectMimeFromBytes(file)) !== 'image/webp') {
    throw new UploadRejectedError('File does not appear to be a valid WebP image.');
  }
}

export function filenameWithWebpExtension(originalFilename: string) {
  const parsed = path.parse(originalFilename);
  const base = parsed.name || 'image';
  return `${base}.webp`;
}

export function syncFileInfoNameWithMultipartFile(
  strapi: Core.Strapi,
  ctx: { request?: { body?: unknown } },
  fileIndex: number,
  file: UploadFile
) {
  try {
    setFileInfoName(ctx, fileIndex, file);
  } catch (e) {
    strapi.log.warn(`${LOG_PREFIX} fileInfo sync skipped`, e);
  }
}

/**
 * Every endpoint that accepts multipart file bytes, verified against `@strapi/upload`'s own route
 * tables rather than inferred from the admin panel's network traffic:
 *
 * - `POST /upload` — the classic multiplexer, which also handles replace (`?id=`) and fileInfo-only
 *   updates. Present in every Strapi 5 release.
 * - `POST /api/upload` — the content API equivalent.
 * - `POST /upload/unstable/stream` — the SSE streaming upload used when the `unstableMediaLibrary`
 *   future flag is on, up to 5.52.
 * - `POST /upload/files` and `POST /upload/files/:id/replace` — added in 5.53, when the admin media
 *   library moved off the classic multiplexer to one request per file. These carry POST despite
 *   `/upload/files` also serving GET; matching only the classic path is why uploads bypassed this
 *   middleware on 5.53 and later.
 *
 * Leading segments are unanchored so a mounted or proxied prefix (`/admin/upload`, `/cms/api/upload`)
 * still matches. Deliberately *not* matched: `/upload/folders`, `/upload/actions/*` and
 * `/upload/unstable/stream-from-urls`, which take JSON rather than file bytes.
 *
 * Koa's router is case-insensitive by default, so normalize the path before matching. Otherwise
 * `POST /UPLOAD` reaches the core upload controller while this matcher skips it.
 */
const UPLOAD_ENDPOINT = /(?:^|\/)upload(?:\/files(?:\/[^/]+\/replace)?|\/unstable\/stream)?$/;

export function isStrapiMultipartUpload(ctx: {
  request?: { method?: string; files?: { files?: unknown } };
  path?: string;
}) {
  if (ctx.request?.method !== 'POST' || !ctx.request?.files?.files) return false;
  const raw = (ctx.path || '').toLowerCase();
  const p = raw.replace(/\/+$/, '') || raw;
  return UPLOAD_ENDPOINT.test(p) || p.includes('/plugins/upload');
}

export async function convertRasterUploadToWebP(
  strapi: Core.Strapi,
  file: UploadFile,
  webpQuality: number
) {
  await optimizeRasterUpload(strapi, file, 'webp', {
    mode: 'webp',
    webpQuality,
    jpegQuality: 80,
    pngCompressionLevel: 9,
    maxWidth: 0,
    maxHeight: 0,
  });
}

function isHeicHeifFile(file: UploadFile): boolean {
  return (
    file.mimetype === 'image/heic' ||
    file.mimetype === 'image/heif' ||
    file.mimetype === 'image/heif-sequence' ||
    isHeicHeifExtension(file.originalFilename)
  );
}

function isUnsupportedHeifError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /heif|hevc|no decoding plugin|unsupported compression|bad seek/i.test(msg);
}

export async function optimizeRasterUpload(
  strapi: Core.Strapi,
  file: UploadFile,
  mode: OptimizationMode,
  optSettings: OptimizationSettings,
  options?: { convertAnimatedGifs?: boolean }
) {
  const inputSource: Buffer | string = file.buffer ?? file.filepath;
  const inputSize = file.buffer
    ? file.buffer.length
    : typeof file.size === 'number' && file.size > 0
      ? file.size
      : (await stat(file.filepath)).size;

  try {
    const sharpFn = getSharp(strapi);
    const metadata = await sharpFn(inputSource, {
      failOn: 'error',
      limitInputPixels: SHARP_LIMIT_INPUT_PIXELS,
    }).metadata();
    const format = metadata.format as string | undefined;

    // SVG, AVIF, and JXL are kept as-is; never downgrade next-gen formats to WebP.
    if (
      !format ||
      format === 'svg' ||
      format === 'avif' ||
      format === 'jxl' ||
      (format === 'gif' && mode === 'compress')
    ) {
      return;
    }

    const isAnimated = (metadata.pages ?? 1) > 1 && (format === 'gif' || format === 'webp');
    if (format === 'gif' && isAnimated && !options?.convertAnimatedGifs) {
      return;
    }

    const sourceWidth = metadata.width ?? 0;
    const sourceHeight = metadata.height ?? 0;
    const targetWidth = optSettings.maxWidth;
    const targetHeight = optSettings.maxHeight;
    const hasTargetWidth = targetWidth > 0;
    const hasTargetHeight = targetHeight > 0;
    const shouldResize =
      sourceWidth > 0 &&
      sourceHeight > 0 &&
      ((hasTargetWidth && sourceWidth > targetWidth) ||
        (hasTargetHeight && sourceHeight > targetHeight));

    if (format === 'webp' && mode === 'webp' && !shouldResize) {
      return;
    }

    let pipeline = sharpFn(inputSource, {
      failOn: 'error',
      animated: isAnimated,
      limitInputPixels: SHARP_LIMIT_INPUT_PIXELS,
    })
      .rotate()
      .keepIccProfile();

    if (shouldResize) {
      pipeline = pipeline.resize(
        hasTargetWidth ? targetWidth : undefined,
        hasTargetHeight ? targetHeight : undefined,
        { fit: 'inside', withoutEnlargement: true }
      );
    }

    if (mode === 'webp') {
      pipeline = pipeline.webp({ quality: optSettings.webpQuality });
    } else {
      switch (format) {
        case 'jpeg':
        case 'jpg':
          pipeline = pipeline.jpeg({ quality: optSettings.jpegQuality, mozjpeg: true });
          break;
        case 'png':
          pipeline = pipeline.png({ compressionLevel: optSettings.pngCompressionLevel });
          break;
        case 'webp':
          pipeline = pipeline.webp({ quality: optSettings.webpQuality });
          break;
        case 'tiff':
          pipeline = pipeline.tiff({ quality: optSettings.jpegQuality });
          break;
        default:
          if (!shouldResize) return;
      }
    }

    const outBuffer = await pipeline.toBuffer();

    if (!shouldResize && outBuffer.length >= inputSize) {
      return;
    }

    if (file.filepath) {
      await writeFile(file.filepath, outBuffer);
    }
    file.size = outBuffer.length;
    if (file.buffer !== undefined) file.buffer = outBuffer;

    if (mode === 'webp') {
      file.mimetype = 'image/webp';
      // Strapi's upload service prefers `detectedMimeType` over `mimetype` when persisting,
      // so leaving the pre-conversion value here would store WebP bytes as image/jpeg.
      if (file.detectedMimeType !== undefined) file.detectedMimeType = 'image/webp';
      file.originalFilename = filenameWithWebpExtension(file.originalFilename);
    }
  } catch (err) {
    if (isHeicHeifFile(file) && isUnsupportedHeifError(err)) {
      strapi.log.warn(
        `${LOG_PREFIX} Skipping HEIC/HEIF optimization for "${file.originalFilename}" (host libvips lacks HEVC decoder): ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }
    strapi.log.error(`${LOG_PREFIX} Sharp optimization failed:`, err);
    throw new UploadRejectedError(
      mode === 'webp' ? 'Could not process this image as WebP.' : 'Could not optimize this image.'
    );
  }
}

type UploadSettings = PluginSettings;

/**
 * Optimizes raster image uploads according to per-file preferences and global settings.
 * Non-image uploads pass through untouched.
 */
async function transformSingleUpload(
  ctx: any,
  strapi: Core.Strapi,
  file: UploadFile,
  fileIndex: number,
  settings: UploadSettings
) {
  if (isWebPFile(file)) {
    await assertBufferIsWebP(file);
  }
  if (await isImageFile(file)) {
    const pref = extractFilePreference(ctx, fileIndex, file.originalFilename);
    const resolved = resolveFileOptimization(pref, settings);

    if (resolved.skip || !resolved.mode || !resolved.settings) {
      return;
    }

    await optimizeRasterUpload(strapi, file, resolved.mode, resolved.settings, {
      convertAnimatedGifs: settings.convertAnimatedGifs,
    });
    syncFileInfoNameWithMultipartFile(strapi, ctx, fileIndex, file);
  }
}

const processedUploadFiles = new WeakSet<object>();

export async function processUploadFileList(
  filesInput: UploadFile | UploadFile[] | undefined,
  ctx: { request?: { body?: unknown } },
  strapi: Core.Strapi
) {
  if (!filesInput) return;
  const rawFiles = Array.isArray(filesInput) ? filesInput : [filesInput];
  const hasPending = rawFiles.some(
    (file) => file && typeof file === 'object' && !processedUploadFiles.has(file)
  );
  if (!hasPending) return;

  const settings = (await strapi.plugin(PLUGIN_NAME).service('settings').get()) as UploadSettings;

  beginRequestMetadataBatch(ctx);
  try {
    for (let fileIndex = 0; fileIndex < rawFiles.length; fileIndex++) {
      const file = rawFiles[fileIndex] as UploadFile;
      if (!file || typeof file !== 'object' || processedUploadFiles.has(file)) {
        continue;
      }
      try {
        if ((!file?.filepath && !file?.buffer) || !file?.originalFilename) {
          throw new UploadRejectedError('Invalid file upload.');
        }

        await transformSingleUpload(ctx, strapi, file, fileIndex, settings);

        processedUploadFiles.add(file);
      } catch (error) {
        const name = file?.originalFilename || 'unknown';

        if (error instanceof UploadRejectedError) {
          strapi.log.warn(`${LOG_PREFIX} Upload refused — "${name}": ${error.message}`);
          throw error;
        }
        strapi.log.error(`${LOG_PREFIX} Unexpected error processing "${name}"`, error);
        throw error;
      }
    }
  } finally {
    endRequestMetadataBatch(ctx);
  }

  stripOptimizerFieldsFromFileInfo(ctx);
}

export async function processUploadFiles(ctx: any, strapi: Core.Strapi) {
  const files = ctx.request?.files?.files;
  if (!files) return;
  await processUploadFileList(files, ctx, strapi);
}
