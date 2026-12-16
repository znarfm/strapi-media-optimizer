import {
  OPTIMIZATION_CHOICES,
  OPTIMIZATION_MODES,
  type OptimizationChoice,
  type OptimizationMode,
  type OptimizationSettings,
  type ResolvedOptimization,
} from '../constants';
import type { PluginSettings } from '../services/settings';

export interface UploadFilePreferenceEntry {
  assetId?: string;
  fileName: string;
  preference: {
    choice: OptimizationChoice;
    custom?: Partial<OptimizationSettings>;
  };
}

export interface ExtractedFilePreference {
  choice?: OptimizationChoice;
  custom?: Partial<OptimizationSettings>;
  mode?: string;
}

const OPTIMIZER_FILE_INFO_KEYS = [
  'optimizationChoice',
  'optimizationCustom',
  'optimizationMode',
  'optimizerAssetId',
] as const;

const isValidChoice = (choice: unknown): choice is OptimizationChoice =>
  typeof choice === 'string' && OPTIMIZATION_CHOICES.includes(choice as OptimizationChoice);

const isValidMode = (mode: unknown): mode is OptimizationMode =>
  typeof mode === 'string' && OPTIMIZATION_MODES.includes(mode as OptimizationMode);

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

const clampDimension = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
};

function parseJsonSafe(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

type FileInfoEntry = { value: unknown; asString: boolean };

type FileInfoState =
  | {
      format: 'object';
      root: Record<string, unknown>;
      value: Record<string, unknown>;
    }
  | {
      format: 'jsonObject';
      root: Record<string, unknown>;
      value: Record<string, unknown>;
    }
  | {
      format: 'array';
      root: Record<string, unknown>;
      entries: FileInfoEntry[];
    }
  | {
      format: 'jsonArray';
      root: Record<string, unknown>;
      entries: FileInfoEntry[];
    };

type RootState = {
  root: Record<string, unknown>;
  dataChild: boolean;
  dirty: boolean;
  fileInfo?: FileInfoState;
};

type RequestMetadata = {
  body: Record<string, unknown>;
  roots: RootState[];
  prefsByAssetId: Map<string, UploadFilePreferenceEntry>;
  prefsByIndex: UploadFilePreferenceEntry[];
  prefsByFileName: Map<string, UploadFilePreferenceEntry>;
  batchDepth: number;
};

/**
 * Per-request metadata cache. Multiline uploads used to re-parse the same JSON body and filter the
 * same preference array for every file, which turns N files over N metadata entries into O(N²)
 * synchronous work before upload. All parsing and indexing happens here once per request body.
 */
const metadataByBody = new WeakMap<object, RequestMetadata>();

function normalizeFileInfoEntries(items: unknown[]): FileInfoEntry[] {
  return items.map((item) => {
    if (typeof item === 'string') {
      const parsed = parseJsonSafe(item);
      if (parsed !== undefined) return { value: parsed, asString: true };
      return { value: item, asString: false };
    }
    return { value: item, asString: false };
  });
}

function createFileInfoState(root: Record<string, unknown>): FileInfoState | undefined {
  const raw = root.fileInfo;
  if (!raw) return undefined;

  if (typeof raw === 'string') {
    const parsed = parseJsonSafe(raw);
    if (Array.isArray(parsed)) {
      return { format: 'jsonArray', root, entries: normalizeFileInfoEntries(parsed) };
    }
    if (parsed && typeof parsed === 'object') {
      return {
        format: 'jsonObject',
        root,
        value: parsed as Record<string, unknown>,
      };
    }
    return undefined;
  }

  if (Array.isArray(raw)) {
    return { format: 'array', root, entries: normalizeFileInfoEntries(raw) };
  }
  if (raw && typeof raw === 'object') {
    return { format: 'object', root, value: raw as Record<string, unknown> };
  }
  return undefined;
}

function createRootState(root: Record<string, unknown>, dataChild: boolean): RootState {
  return {
    root,
    dataChild,
    dirty: false,
    fileInfo: createFileInfoState(root),
  };
}

function readPreferences(
  roots: Record<string, unknown>[]
): Pick<RequestMetadata, 'prefsByAssetId' | 'prefsByIndex' | 'prefsByFileName'> {
  const prefsByAssetId = new Map<string, UploadFilePreferenceEntry>();
  const prefsByFileName = new Map<string, UploadFilePreferenceEntry>();
  let prefsByIndex: UploadFilePreferenceEntry[] = [];

  for (const root of roots) {
    const raw = root.imageOptimizerPreferences;
    if (!raw) continue;
    const parsed = parseJsonSafe(raw);
    if (!Array.isArray(parsed)) continue;

    prefsByIndex = parsed.filter((item): item is UploadFilePreferenceEntry =>
      Boolean(
        item &&
        typeof item === 'object' &&
        typeof (item as UploadFilePreferenceEntry).fileName === 'string'
      )
    );
    for (const entry of prefsByIndex) {
      if (entry.assetId && !prefsByAssetId.has(entry.assetId)) {
        prefsByAssetId.set(entry.assetId, entry);
      }
      const key = entry.fileName.trim().toLowerCase();
      if (!prefsByFileName.has(key)) prefsByFileName.set(key, entry);
    }
    break;
  }

  return { prefsByAssetId, prefsByIndex, prefsByFileName };
}

function getRequestMetadata(ctx: { request?: { body?: unknown } }): RequestMetadata | null {
  const body = ctx.request?.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') return null;

  const cached = metadataByBody.get(body);
  if (cached) return cached;

  const roots: RootState[] = [createRootState(body, false)];
  const parsedData = parseJsonSafe(body.data);
  if (parsedData && typeof parsedData === 'object') {
    roots.push(
      createRootState(parsedData as Record<string, unknown>, typeof body.data === 'string')
    );
  }

  const meta: RequestMetadata = {
    body,
    roots,
    ...readPreferences(roots.map((entry) => entry.root)),
    batchDepth: 0,
  };
  metadataByBody.set(body, meta);
  return meta;
}

function flushRequestMetadata(meta: RequestMetadata): void {
  for (const rootState of meta.roots) {
    const state = rootState.fileInfo;
    if (state) {
      if (state.format === 'array') {
        state.root.fileInfo = state.entries.map((entry) =>
          entry.asString ? JSON.stringify(entry.value) : entry.value
        );
      } else if (state.format === 'jsonArray') {
        state.root.fileInfo = state.entries.map((entry) => JSON.stringify(entry.value));
      } else if (state.format === 'jsonObject') {
        state.root.fileInfo = JSON.stringify(state.value);
      }
    }
    if (rootState.dataChild && rootState.dirty) {
      meta.body.data = JSON.stringify(rootState.root);
    }
  }
}

/** Keep per-file metadata mutations in memory until the whole upload batch is processed. */
export function beginRequestMetadataBatch(ctx: { request?: { body?: unknown } }): void {
  const meta = getRequestMetadata(ctx);
  if (meta) meta.batchDepth += 1;
}

export function endRequestMetadataBatch(ctx: { request?: { body?: unknown } }): void {
  const meta = getRequestMetadata(ctx);
  if (!meta) return;
  meta.batchDepth = Math.max(0, meta.batchDepth - 1);
  if (meta.batchDepth === 0) flushRequestMetadata(meta);
}

function getFileInfoObject(
  meta: RequestMetadata,
  fileIndex: number
): Record<string, unknown> | null {
  for (const rootState of meta.roots) {
    const state = rootState.fileInfo;
    if (!state) continue;

    if (state.format === 'object' || state.format === 'jsonObject') {
      return state.value;
    }
    const entry = state.entries[fileIndex];
    if (entry && entry.value && typeof entry.value === 'object') {
      return entry.value as Record<string, unknown>;
    }
  }
  return null;
}

/**
 * Update the stored name in every fileInfo representation of the request. Operates on the cached
 * parsed objects; stringification happens once when the batch flushes.
 */
export function setFileInfoName(
  ctx: { request?: { body?: unknown } },
  fileIndex: number,
  file: { originalFilename: string }
): void {
  const meta = getRequestMetadata(ctx);
  if (!meta) return;

  for (const rootState of meta.roots) {
    const state = rootState.fileInfo;
    if (!state) continue;

    if (state.format === 'object' || state.format === 'jsonObject') {
      state.value.name = file.originalFilename;
      rootState.dirty = true;
    } else {
      const entry = state.entries[fileIndex];
      if (entry && entry.value && typeof entry.value === 'object') {
        (entry.value as Record<string, unknown>).name = file.originalFilename;
        rootState.dirty = true;
      }
    }
  }

  if (meta.batchDepth === 0) flushRequestMetadata(meta);
}

/**
 * Extracts the per-file optimization preference sent by the admin upload enhancer or API caller.
 * Matches in order: `optimizerAssetId`, `fileIndex` in `imageOptimizerPreferences`, `fileName` match,
 * and finally inline `fileInfo` fields.
 */
export function extractFilePreference(
  ctx: { request?: { body?: unknown } },
  fileIndex: number,
  fileName: string
): ExtractedFilePreference {
  const meta = getRequestMetadata(ctx);
  if (!meta) return {};

  const fileInfo = getFileInfoObject(meta, fileIndex);
  const assetId =
    typeof fileInfo?.optimizerAssetId === 'string' ? fileInfo.optimizerAssetId : undefined;
  const normalizedTarget = fileName.trim().toLowerCase();

  let matched: UploadFilePreferenceEntry | undefined;

  if (assetId) {
    matched = meta.prefsByAssetId.get(assetId);
  }
  if (!matched && meta.prefsByIndex[fileIndex]) {
    matched = meta.prefsByIndex[fileIndex];
  }
  if (!matched) {
    matched = meta.prefsByFileName.get(normalizedTarget);
  }

  if (matched?.preference) {
    return {
      choice: isValidChoice(matched.preference.choice) ? matched.preference.choice : undefined,
      custom:
        matched.preference.custom && typeof matched.preference.custom === 'object'
          ? matched.preference.custom
          : undefined,
    };
  }

  if (fileInfo) {
    return {
      choice: isValidChoice(fileInfo.optimizationChoice) ? fileInfo.optimizationChoice : undefined,
      custom:
        fileInfo.optimizationCustom && typeof fileInfo.optimizationCustom === 'object'
          ? (fileInfo.optimizationCustom as Partial<OptimizationSettings>)
          : undefined,
      mode: typeof fileInfo.optimizationMode === 'string' ? fileInfo.optimizationMode : undefined,
    };
  }

  return {};
}

/**
 * Resolves the effective optimization mode and quality/resize parameters for a single upload.
 */
export function resolveFileOptimization(
  pref: ExtractedFilePreference,
  settings: PluginSettings
): ResolvedOptimization {
  const hasExplicitChoice = isValidChoice(pref.choice);

  if (!hasExplicitChoice && pref.mode) {
    if (pref.mode === 'none') {
      return { skip: true };
    }
    if (isValidMode(pref.mode)) {
      return {
        skip: false,
        mode: pref.mode,
        settings: {
          mode: pref.mode,
          webpQuality: settings.webpQuality,
          jpegQuality: settings.jpegQuality,
          pngCompressionLevel: settings.pngCompressionLevel,
          maxWidth: 0,
          maxHeight: 0,
        },
      };
    }
  }

  if (!hasExplicitChoice && !settings.webpConversionEnabled) {
    return { skip: true };
  }

  const choice = hasExplicitChoice ? pref.choice! : settings.defaultChoice;

  if (choice === 'original') {
    return { skip: true };
  }

  if (choice === 'global') {
    return {
      skip: false,
      mode: settings.defaultMode,
      settings: {
        mode: settings.defaultMode,
        webpQuality: settings.webpQuality,
        jpegQuality: settings.jpegQuality,
        pngCompressionLevel: settings.pngCompressionLevel,
        maxWidth: 0,
        maxHeight: 0,
      },
    };
  }

  const custom = pref.custom ?? {};
  const mode = isValidMode(custom.mode) ? custom.mode : settings.defaultMode;

  return {
    skip: false,
    mode,
    settings: {
      mode,
      webpQuality: clampInt(custom.webpQuality, 1, 100, settings.webpQuality),
      jpegQuality: clampInt(custom.jpegQuality, 1, 100, settings.jpegQuality),
      pngCompressionLevel: clampInt(custom.pngCompressionLevel, 0, 9, settings.pngCompressionLevel),
      maxWidth: clampDimension(custom.maxWidth),
      maxHeight: clampDimension(custom.maxHeight),
    },
  };
}

function cleanFileInfoObj(obj: Record<string, unknown>): boolean {
  let changed = false;
  for (const key of OPTIMIZER_FILE_INFO_KEYS) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      delete obj[key];
      changed = true;
    }
  }
  return changed;
}

/**
 * Removes plugin-specific fields from `ctx.request.body.fileInfo` and `imageOptimizerPreferences`
 * so Strapi's core `fileInfo` schema validator never rejects extra keys.
 */
export function stripOptimizerFieldsFromFileInfo(ctx: { request?: { body?: unknown } }): void {
  const meta = getRequestMetadata(ctx);
  if (!meta) return;

  delete meta.body.imageOptimizerPreferences;

  for (const rootState of meta.roots) {
    let changed = false;
    if (
      rootState.root !== meta.body &&
      Object.prototype.hasOwnProperty.call(rootState.root, 'imageOptimizerPreferences')
    ) {
      delete rootState.root.imageOptimizerPreferences;
      changed = true;
    }

    const state = rootState.fileInfo;
    if (state) {
      if (state.format === 'object' || state.format === 'jsonObject') {
        if (cleanFileInfoObj(state.value)) changed = true;
      } else {
        for (const entry of state.entries) {
          if (entry.value && typeof entry.value === 'object') {
            if (cleanFileInfoObj(entry.value as Record<string, unknown>)) changed = true;
          }
        }
      }
    }

    if (changed) {
      rootState.dirty = true;
    }
  }

  flushRequestMetadata(meta);
}
