import { writeFile } from 'fs/promises';
import path from 'path';
import { getSharp } from '../host-sharp';
import type { Core } from '@strapi/strapi';
import { PLUGIN_NAME, type OptimizationMode, type OptimizationSettings } from '../constants';
import type { PluginSettings } from '../services/settings';
import { applyFileTypePolicy } from './file-type-policy';
import { checkUploadFilename, describeForLog, randomisedFilename } from './filename-safety';
import { scanPdfActiveContent } from './pdf-active-content';
import { inspectPdfUpload, isPdfFile } from './pdf-validation';
import { hasSvgSignature, isSvgFile, validateSvgFile } from './svg-validation';
import {
  TYPE_SNIFF_BYTES,
  detectMimeFromBuffer,
  readHeadBytes,
  readWholeUpload,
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

const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/bmp',
  'image/tiff',
  'image/webp',
  'image/avif',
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

export async function optimizeRasterUpload(
  strapi: Core.Strapi,
  file: UploadFile,
  mode: OptimizationMode,
  optSettings: OptimizationSettings
) {
  const input = await readWholeUpload(file);
  try {
    const sharpFn = getSharp(strapi);
    const metadata = await sharpFn(input, { failOn: 'error' }).metadata();
    const format = metadata.format as string | undefined;

    // SVG is kept as-is; never rasterise it to WebP or any raster format.
    if (!format || format === 'svg' || (format === 'gif' && mode === 'compress')) {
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

    const isAnimated = (metadata.pages ?? 1) > 1 && (format === 'gif' || format === 'webp');
    let pipeline = sharpFn(input, { failOn: 'error', animated: isAnimated }).rotate();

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
        case 'avif':
          pipeline = pipeline.avif({ quality: optSettings.jpegQuality });
          break;
        default:
          if (!shouldResize) return;
      }
    }

    const outBuffer = await pipeline.toBuffer();

    if (mode === 'compress' && !shouldResize && outBuffer.length >= input.length) {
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
    strapi.log.error(`${LOG_PREFIX} Sharp optimization failed:`, err);
    throw new UploadRejectedError(
      mode === 'webp' ? 'Could not process this image as WebP.' : 'Could not optimize this image.'
    );
  }
}

type UploadSettings = PluginSettings;

/**
 * Default-deny gate: the filename must be safe and the bytes must be a type we permit.
 *
 * Runs before every other handler and independently of `webpConversionEnabled`, so pausing the
 * convertor cannot reopen the door. The validated name is written back onto the file, which matters
 * because Strapi core derives the extension from the name with `path.extname()` — validating one
 * string and letting core parse a different one is how filename tricks survive.
 */
async function enforceUploadPolicy(
  ctx: any,
  strapi: Core.Strapi,
  file: UploadFile,
  fileIndex: number,
  settings: UploadSettings
) {
  const nameCheck = checkUploadFilename(file.originalFilename);
  if (nameCheck.outcome === 'invalid') {
    if (nameCheck.diagnostic) {
      strapi.log.warn(`${LOG_PREFIX} filename rejected — ${nameCheck.diagnostic}`);
    }
    throw new UploadRejectedError(nameCheck.errorMessage);
  }

  if (nameCheck.safeName !== file.originalFilename) {
    file.originalFilename = nameCheck.safeName;
    syncFileInfoNameWithMultipartFile(strapi, ctx, fileIndex, file);
  }

  const typeCheck = await applyFileTypePolicy(
    file,
    file.originalFilename,
    settings.allowedFileExtensions,
    { blockMultipleExtensions: settings.blockMultipleExtensions }
  );
  if (typeCheck.outcome === 'rejected') {
    if (typeCheck.diagnostic) {
      strapi.log.warn(
        `${LOG_PREFIX} "${describeForLog(file.originalFilename)}" rejected — ${typeCheck.diagnostic}`
      );
    }
    throw new UploadRejectedError(typeCheck.errorMessage);
  }
}

/**
 * Validation and normalisation for a single upload: PDF checks, SVG scanning, WebP conversion.
 * Returns early once a file has been fully handled by one of those paths.
 */
async function transformSingleUpload(
  ctx: any,
  strapi: Core.Strapi,
  file: UploadFile,
  fileIndex: number,
  settings: UploadSettings
) {
  const { pdfValidationEnabled, maxSvgSizeMb, blockPdfActiveContent } = settings;

  if (pdfValidationEnabled) {
    const pdfCheck = await inspectPdfUpload(file);
    if (pdfCheck.outcome === 'invalid') {
      if (pdfCheck.diagnostic) {
        strapi.log.warn(
          `${LOG_PREFIX} "${describeForLog(file.originalFilename)}" rejected — ${pdfCheck.diagnostic}`
        );
      }
      throw new UploadRejectedError(pdfCheck.errorMessage);
    }
    if (pdfCheck.outcome === 'valid') {
      // Streams the file, so this runs at any size the host accepts — no PDF is stored unscanned.
      if (blockPdfActiveContent) {
        const scan = await scanPdfActiveContent(file);
        if (scan.outcome === 'blocked') {
          strapi.log.warn(
            `${LOG_PREFIX} "${describeForLog(file.originalFilename)}" active content — ${scan.diagnostic}`
          );
          throw new UploadRejectedError(scan.errorMessage);
        }
        if (scan.outcome === 'inconclusive') {
          strapi.log.warn(
            `${LOG_PREFIX} "${describeForLog(file.originalFilename)}" rejected — active-content scan was inconclusive: ${scan.diagnostic}`
          );
          throw new UploadRejectedError(
            'PDF rejected: active-content scanning could not verify this document.'
          );
        }
      }
      // Bytes are confirmed, so a `.pdf` sent as octet-stream can be safely normalised.
      file.mimetype = 'application/pdf';
      return;
    }
  } else if (isPdfFile(file)) {
    return;
  }

  // Content security scanning is never gated on `webpConversionEnabled` — pausing the
  // convertor must not quietly re-open the door to scriptable uploads. Sniffing the bytes
  // as well as the declared type catches an SVG renamed to slip past the extension check.
  if (isSvgFile(file) || (await hasSvgSignature(file))) {
    const svgCheck = await validateSvgFile(file, maxSvgSizeMb * 1024 * 1024);
    if (svgCheck.outcome === 'invalid') {
      throw new UploadRejectedError(svgCheck.errorMessage);
    }
    return;
  }

  if (await isImageFile(file)) {
    if (isWebPFile(file)) {
      await assertBufferIsWebP(file);
    }

    const pref = extractFilePreference(ctx, fileIndex, file.originalFilename);
    const resolved = resolveFileOptimization(pref, settings);

    if (resolved.skip || !resolved.mode || !resolved.settings) {
      return;
    }

    await optimizeRasterUpload(strapi, file, resolved.mode, resolved.settings);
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
  const filesToProcess = rawFiles.filter(
    (file) => file && typeof file === 'object' && !processedUploadFiles.has(file)
  );
  if (filesToProcess.length === 0) return;

  const settings = (await strapi.plugin(PLUGIN_NAME).service('settings').get()) as UploadSettings;

  beginRequestMetadataBatch(ctx);
  try {
    for (let fileIndex = 0; fileIndex < filesToProcess.length; fileIndex++) {
      const file = filesToProcess[fileIndex] as UploadFile;
      try {
        if ((!file?.filepath && !file?.buffer) || !file?.originalFilename) {
          throw new UploadRejectedError('Invalid file upload.');
        }

        if (settings.fileTypePolicyEnabled) {
          await enforceUploadPolicy(ctx, strapi, file, fileIndex, settings);
        }

        await transformSingleUpload(ctx, strapi, file, fileIndex, settings);

        // Last, so the extension is the final one — a JPEG that became a WebP is renamed as a WebP.
        if (settings.randomizeStoredFilenames) {
          file.originalFilename = randomisedFilename(file.originalFilename);
          syncFileInfoNameWithMultipartFile(strapi, ctx, fileIndex, file);
        }
        processedUploadFiles.add(file);
      } catch (error) {
        const name = file?.originalFilename || 'unknown';

        if (error instanceof UploadRejectedError) {
          strapi.log.warn(
            `${LOG_PREFIX} Upload refused — "${describeForLog(name)}": ${error.message}`
          );
          throw error;
        }
        strapi.log.error(
          `${LOG_PREFIX} Unexpected error processing "${describeForLog(name)}"`,
          error
        );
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
