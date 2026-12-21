import { getFetchClient } from '@strapi/strapi/admin';
import { PLUGIN_ID, type OptimizationChoice, type OptimizationMode } from '../pluginId';

/**
 * Strapi mounts plugin **admin** routes at `/{pluginName}/…` (not under `/admin/plugins/…`).
 * `getFetchClient` prepends `window.strapi.backendURL` and sends the admin JWT.
 */
const basePath = () => `/${PLUGIN_ID}`;

function shortErrorMessage(message: string): string {
  const t = message.trim();
  if (t.startsWith('<!') || t.toLowerCase().includes('<!doctype')) {
    return 'Unexpected HTML response (check API URL and authentication).';
  }
  return t.length > 280 ? `${t.slice(0, 280)}…` : t;
}

/** Strapi / axios-style error bodies: `{ error: { message } }` on `response.data`. */
function messageFromResponseData(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as Record<string, unknown>;
  const err = d.error;
  if (
    err &&
    typeof err === 'object' &&
    typeof (err as Record<string, unknown>).message === 'string'
  ) {
    return (err as Record<string, unknown>).message as string;
  }
  if (typeof d.message === 'string') return d.message;
  return undefined;
}

function unwrapError(e: unknown): string {
  if (e && typeof e === 'object') {
    const err = e as Record<string, unknown>;
    const response = err.response as Record<string, unknown> | undefined;
    const fromBody = messageFromResponseData(response?.data);
    if (fromBody) return shortErrorMessage(fromBody);
    if (typeof err.message === 'string') return shortErrorMessage(err.message);
  }
  if (e instanceof Error && e.message) return shortErrorMessage(e.message);
  return 'Request failed';
}

export type PluginSettings = {
  defaultChoice: OptimizationChoice;
  defaultMode: OptimizationMode;
  webpQuality: number;
  jpegQuality: number;
  pngCompressionLevel: number;
  webpConversionEnabled: boolean;
  convertAnimatedGifs: boolean;
};

/**
 * The host project's upload ceiling. Read-only here — it belongs to `config/middlewares.ts`, not
 * to this plugin, so the panel reports it rather than offering to change it.
 */
export type UploadLimitInfo = {
  bytes: number;
  formatted: string;
  source: string;
};

/** Accepted ranges, supplied by the server so the form never validates against a stale copy. */
export type SettingsLimits = {
  minWebpQuality: number;
  maxWebpQuality: number;
  minJpegQuality: number;
  maxJpegQuality: number;
  minPngCompressionLevel: number;
  maxPngCompressionLevel: number;
};

const FALLBACK_LIMITS: SettingsLimits = {
  minWebpQuality: 1,
  maxWebpQuality: 100,
  minJpegQuality: 1,
  maxJpegQuality: 100,
  minPngCompressionLevel: 0,
  maxPngCompressionLevel: 9,
};

export async function getSettings(): Promise<{
  settings: PluginSettings;
  limits: SettingsLimits;
  uploadLimit: UploadLimitInfo | null;
}> {
  const { get } = getFetchClient();
  try {
    const { data } = await get(`${basePath()}/settings`);
    const body = data as {
      data?: PluginSettings;
      meta?: { limits?: Partial<SettingsLimits>; uploadLimit?: UploadLimitInfo };
    };
    if (!body?.data) throw new Error('Invalid settings response');
    // Merged rather than substituted: older server builds predate `meta.limits` entirely, and
    // builds between then and the file-type policy send it without the extension fields.
    return {
      settings: body.data,
      limits: { ...FALLBACK_LIMITS, ...body.meta?.limits },
      uploadLimit: body.meta?.uploadLimit ?? null,
    };
  } catch (e) {
    throw new Error(unwrapError(e));
  }
}

async function requestData<T>(
  call: (client: ReturnType<typeof getFetchClient>) => Promise<{ data: unknown }>,
  invalidMessage: string
): Promise<T> {
  const client = getFetchClient();
  try {
    const { data } = await call(client);
    const body = data as { data?: T };
    if (!body?.data) throw new Error(invalidMessage);
    return body.data;
  } catch (e) {
    throw new Error(unwrapError(e));
  }
}

export async function putSettings(payload: Partial<PluginSettings>): Promise<PluginSettings> {
  return requestData(
    ({ put }) => put(`${basePath()}/settings`, payload),
    'Invalid settings response'
  );
}

export async function postMigrationPreview(oldUrlPrefix: string, newUrlPrefix: string) {
  return requestData<{ matchCount: number; samples: string[] }>(
    ({ post }) => post(`${basePath()}/migration/preview`, { oldUrlPrefix, newUrlPrefix }),
    'Invalid preview response'
  );
}

export async function postMigrationReplaceUrls(oldUrlPrefix: string, newUrlPrefix: string) {
  return requestData<{ updated: number; previewMatchCount: number }>(
    ({ post }) => post(`${basePath()}/migration/replace-urls`, { oldUrlPrefix, newUrlPrefix }),
    'Invalid replace response'
  );
}

export type S3TestConnectionResult = {
  ok: boolean;
  message: string;
  sourceObjectCount?: number;
  sourceObjectCountTruncated?: boolean;
};

export async function postS3TestConnection(payload: Record<string, unknown>) {
  return requestData<S3TestConnectionResult>(
    ({ post }) => post(`${basePath()}/migration/s3-test-connection`, payload),
    'Invalid S3 test response'
  );
}

export async function postS3CopyBatch(payload: Record<string, unknown>) {
  return requestData<{
    copiedKeys: string[];
    skippedKeys?: string[];
    nextContinuationToken?: string;
    done: boolean;
    listed: number;
  }>(
    ({ post }) => post(`${basePath()}/migration/s3-copy-batch`, payload),
    'Invalid S3 copy response'
  );
}

export type S3DeleteBatchResult = {
  deleted: number;
  nextContinuationToken?: string;
  done: boolean;
  listed: number;
};

export async function postS3DeleteBatch(payload: Record<string, unknown>) {
  return requestData<S3DeleteBatchResult>(
    ({ post }) => post(`${basePath()}/migration/s3-delete-batch`, payload),
    'Invalid S3 delete response'
  );
}

/* ------------------------------------------------------------------ */
/*  Local → S3 Migration API                                           */
/* ------------------------------------------------------------------ */

export type LocalMigrationStats = { count: number; totalSizeMB: number };

export type LocalMigrationBatchResult = {
  results: { id: number; ok: boolean; newUrl?: string; error?: string }[];
  processed: number;
  succeeded: number;
  failed: number;
  remaining: number;
  nextCursor?: number;
  exhausted?: boolean;
  done: boolean;
};

export async function getLocalMigrationStats(): Promise<LocalMigrationStats> {
  return requestData<LocalMigrationStats>(
    ({ get }) => get(`${basePath()}/local-migration/stats`),
    'Invalid stats response'
  );
}

export async function postLocalMigrationTestConnection(payload: {
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Promise<{ ok: boolean; message: string }> {
  return requestData<{ ok: boolean; message: string }>(
    ({ post }) => post(`${basePath()}/local-migration/test-connection`, payload),
    'Invalid response'
  );
}

export async function postLocalMigrationBatch(payload: {
  cursor: number;
  batchSize: number;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  baseUrl: string;
  keyPrefix: string;
  preserveFolders: boolean;
  deleteLocal: boolean;
  provider: string;
}): Promise<LocalMigrationBatchResult> {
  return requestData<LocalMigrationBatchResult>(
    ({ post }) => post(`${basePath()}/local-migration/migrate-batch`, payload),
    'Invalid migration response'
  );
}

/* ------------------------------------------------------------------ */
/*  Conversion API                                                      */
/* ------------------------------------------------------------------ */

export type ConversionStats = {
  total: number;
  alreadyWebP: number;
  needsConversion: number;
};

export type ConversionFile = {
  id: number;
  name: string;
  url: string;
  mime: string;
  size: number;
  ext: string;
  hash: string;
  formats?: Record<string, { url: string; [key: string]: unknown }> | null;
};

export type ConversionFileList = {
  files: ConversionFile[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

export type ConversionBatchResult = {
  converted: number;
  failed: number;
  errors: { id: number; name: string; error: string }[];
  /** KB of the original files that were successfully converted. */
  originalKB: number;
  /** KB of the resulting WebP files. */
  newKB: number;
  /** originalKB − newKB (can be negative if WebP is somehow larger). */
  savedKB: number;
};

export async function getConversionStats(): Promise<ConversionStats> {
  return requestData<ConversionStats>(
    ({ get }) => get(`${basePath()}/conversion/stats`),
    'Invalid stats response'
  );
}

export async function getConversionFiles(
  page: number,
  pageSize: number,
  search?: string,
  mime?: string
): Promise<ConversionFileList> {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (search?.trim()) params.set('search', search.trim());
  if (mime) params.set('mime', mime);
  return requestData<ConversionFileList>(
    ({ get }) => get(`${basePath()}/conversion/files?${params.toString()}`),
    'Invalid file list response'
  );
}

export async function postConversionBatch(payload: {
  fileIds: number[];
  quality: number;
  losslessMimes?: string[];
}): Promise<ConversionBatchResult> {
  return requestData<ConversionBatchResult>(
    ({ post }) => post(`${basePath()}/conversion/convert-batch`, payload),
    'Invalid conversion response'
  );
}
