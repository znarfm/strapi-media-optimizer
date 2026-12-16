import { open, readFile } from 'fs/promises';

/**
 * The multipart file shape Strapi's body parser hands to the upload middleware, plus the byte
 * readers used for image type sniffing and optimization.
 */
export interface UploadFile {
  originalFilename: string;
  filepath: string;
  mimetype: string;
  size: number;
  /** Present only when the host is configured to buffer uploads in memory. */
  buffer?: Buffer;
  /** Set by Strapi's upload security middleware before the upload service runs. */
  detectedMimeType?: string;
}

/** Enough for `file-type` to identify raster image formats. */
export const TYPE_SNIFF_BYTES = 8192;

/** First `length` bytes of the upload. */
export async function readHeadBytes(file: UploadFile, length: number): Promise<Buffer> {
  if (file.buffer) return file.buffer.subarray(0, length);
  const handle = await open(file.filepath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Whole file, used when passing raster image bytes to Sharp. */
export async function readWholeUpload(file: UploadFile): Promise<Buffer> {
  return file.buffer ?? (await readFile(file.filepath));
}

type FileTypeFromBufferFn = (buffer: Uint8Array) => Promise<{ mime: string } | undefined>;
let cachedFileTypeFromBuffer: FileTypeFromBufferFn | null = null;

/**
 * Lazy ESM import of `file-type` so the CommonJS server bundle works across Node 18+.
 */
export async function detectMimeFromBuffer(head: Buffer): Promise<string | undefined> {
  if (!cachedFileTypeFromBuffer) {
    const mod = await import('file-type');
    cachedFileTypeFromBuffer = mod.fileTypeFromBuffer;
  }
  return (await cachedFileTypeFromBuffer(head))?.mime;
}
