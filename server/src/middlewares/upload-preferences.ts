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

function getBodyRoots(ctx: { request?: { body?: unknown } }): Record<string, unknown>[] {
  const body = ctx.request?.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') return [];

  const roots: Record<string, unknown>[] = [body];
  const parsedData = parseJsonSafe(body.data);
  if (parsedData && typeof parsedData === 'object') {
    roots.push(parsedData as Record<string, unknown>);
  }
  return roots;
}

function parsePreferencesArray(roots: Record<string, unknown>[]): UploadFilePreferenceEntry[] {
  for (const root of roots) {
    const raw = root.imageOptimizerPreferences;
    if (!raw) continue;
    const parsed = parseJsonSafe(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is UploadFilePreferenceEntry =>
        Boolean(
          item &&
          typeof item === 'object' &&
          typeof (item as UploadFilePreferenceEntry).fileName === 'string'
        )
      );
    }
  }
  return [];
}

function getFileInfoObject(
  roots: Record<string, unknown>[],
  fileIndex: number
): Record<string, unknown> | null {
  for (const root of roots) {
    const fi = root.fileInfo;
    if (!fi) continue;

    if (typeof fi === 'string') {
      const parsed = parseJsonSafe(fi);
      if (Array.isArray(parsed)) {
        const entry = parsed[fileIndex];
        const obj = typeof entry === 'string' ? parseJsonSafe(entry) : entry;
        if (obj && typeof obj === 'object') return obj as Record<string, unknown>;
      } else if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } else if (Array.isArray(fi)) {
      const entry = fi[fileIndex];
      const obj = typeof entry === 'string' ? parseJsonSafe(entry) : entry;
      if (obj && typeof obj === 'object') return obj as Record<string, unknown>;
    } else if (typeof fi === 'object') {
      return fi as Record<string, unknown>;
    }
  }
  return null;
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
  const roots = getBodyRoots(ctx);
  if (roots.length === 0) return {};

  const preferences = parsePreferencesArray(roots);
  const fileInfo = getFileInfoObject(roots, fileIndex);
  const assetId =
    typeof fileInfo?.optimizerAssetId === 'string' ? fileInfo.optimizerAssetId : undefined;
  const normalizedTarget = fileName.trim().toLowerCase();

  let matched: UploadFilePreferenceEntry | undefined;

  if (assetId) {
    matched = preferences.find((entry) => entry.assetId === assetId);
  }
  if (!matched && preferences[fileIndex]) {
    matched = preferences[fileIndex];
  }
  if (!matched) {
    matched = preferences.find((entry) => entry.fileName.trim().toLowerCase() === normalizedTarget);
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
  const body = ctx.request?.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') return;

  delete body.imageOptimizerPreferences;

  const cleanRoot = (root: Record<string, unknown>): boolean => {
    let rootChanged = false;
    if (Object.prototype.hasOwnProperty.call(root, 'imageOptimizerPreferences')) {
      delete root.imageOptimizerPreferences;
      rootChanged = true;
    }
    const fi = root.fileInfo;
    if (!fi) return rootChanged;

    if (typeof fi === 'string') {
      const parsed = parseJsonSafe(fi);
      if (Array.isArray(parsed)) {
        const cleaned = parsed.map((item) => {
          if (typeof item === 'string') {
            const obj = parseJsonSafe(item);
            if (obj && typeof obj === 'object') {
              cleanFileInfoObj(obj as Record<string, unknown>);
              return JSON.stringify(obj);
            }
          } else if (item && typeof item === 'object') {
            cleanFileInfoObj(item as Record<string, unknown>);
          }
          return item;
        });
        root.fileInfo = cleaned.map((item) =>
          typeof item === 'string' ? item : JSON.stringify(item)
        );
        rootChanged = true;
      } else if (parsed && typeof parsed === 'object') {
        if (cleanFileInfoObj(parsed as Record<string, unknown>)) {
          root.fileInfo = JSON.stringify(parsed);
          rootChanged = true;
        }
      }
    } else if (Array.isArray(fi)) {
      for (let i = 0; i < fi.length; i++) {
        const item = fi[i];
        if (typeof item === 'string') {
          const obj = parseJsonSafe(item);
          if (obj && typeof obj === 'object' && cleanFileInfoObj(obj as Record<string, unknown>)) {
            fi[i] = JSON.stringify(obj);
            rootChanged = true;
          }
        } else if (item && typeof item === 'object') {
          if (cleanFileInfoObj(item as Record<string, unknown>)) {
            rootChanged = true;
          }
        }
      }
    } else if (typeof fi === 'object') {
      if (cleanFileInfoObj(fi as Record<string, unknown>)) {
        rootChanged = true;
      }
    }

    return rootChanged;
  };

  cleanRoot(body);

  if (typeof body.data === 'string') {
    const parsedData = parseJsonSafe(body.data);
    if (
      parsedData &&
      typeof parsedData === 'object' &&
      cleanRoot(parsedData as Record<string, unknown>)
    ) {
      body.data = JSON.stringify(parsedData);
    }
  } else if (body.data && typeof body.data === 'object') {
    cleanRoot(body.data as Record<string, unknown>);
  }
}
