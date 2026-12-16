import type { Core } from '@strapi/strapi';
import {
  OPTIMIZATION_CHOICES,
  OPTIMIZATION_MODES,
  PLUGIN_NAME,
  SETTINGS_STORE_KEY,
  type OptimizationChoice,
  type OptimizationMode,
} from '../constants';

export type PluginSettings = {
  defaultChoice: OptimizationChoice;
  defaultMode: OptimizationMode;
  webpQuality: number;
  jpegQuality: number;
  pngCompressionLevel: number;
  webpConversionEnabled: boolean;
  convertAnimatedGifs: boolean;
};

const DEFAULTS: PluginSettings = {
  defaultChoice: 'global',
  defaultMode: 'webp',
  webpQuality: 82,
  jpegQuality: 80,
  pngCompressionLevel: 9,
  webpConversionEnabled: true,
  convertAnimatedGifs: false,
};

/**
 * Accepted ranges, served to the admin panel via the settings endpoint so the form and the
 * server clamp cannot drift apart.
 */
export const SETTINGS_LIMITS = {
  minWebpQuality: 1,
  maxWebpQuality: 100,
  minJpegQuality: 1,
  maxJpegQuality: 100,
  minPngCompressionLevel: 0,
  maxPngCompressionLevel: 9,
  optimizationChoices: OPTIMIZATION_CHOICES,
  optimizationModes: OPTIMIZATION_MODES,
} as const;

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function clampQuality(q: unknown, fallback = DEFAULTS.webpQuality): number {
  const n = parseFiniteNumber(q);
  if (n === null) return fallback;
  return Math.min(
    SETTINGS_LIMITS.maxWebpQuality,
    Math.max(SETTINGS_LIMITS.minWebpQuality, Math.round(n))
  );
}

function clampJpegQuality(q: unknown, fallback = DEFAULTS.jpegQuality): number {
  const n = parseFiniteNumber(q);
  if (n === null) return fallback;
  return Math.min(
    SETTINGS_LIMITS.maxJpegQuality,
    Math.max(SETTINGS_LIMITS.minJpegQuality, Math.round(n))
  );
}

function clampPngCompression(level: unknown, fallback = DEFAULTS.pngCompressionLevel): number {
  const n = parseFiniteNumber(level);
  if (n === null) return fallback;
  return Math.min(
    SETTINGS_LIMITS.maxPngCompressionLevel,
    Math.max(SETTINGS_LIMITS.minPngCompressionLevel, Math.round(n))
  );
}

function normaliseChoice(choice: unknown, fallback: OptimizationChoice): OptimizationChoice {
  if (typeof choice === 'string' && OPTIMIZATION_CHOICES.includes(choice as OptimizationChoice)) {
    return choice as OptimizationChoice;
  }
  return fallback;
}

function normaliseMode(mode: unknown, fallback: OptimizationMode): OptimizationMode {
  if (typeof mode === 'string' && OPTIMIZATION_MODES.includes(mode as OptimizationMode)) {
    return mode as OptimizationMode;
  }
  return fallback;
}

export default ({ strapi }: { strapi: Core.Strapi }) => {
  const getStore = () =>
    strapi.store({ type: 'plugin', name: PLUGIN_NAME, key: SETTINGS_STORE_KEY });

  async function get(): Promise<PluginSettings> {
    const stored = (await getStore().get({})) as Partial<PluginSettings> | null;
    const configDefaults = (strapi.config.get(`plugin::${PLUGIN_NAME}`) ??
      {}) as Partial<PluginSettings>;
    const webpConversionEnabled =
      typeof stored?.webpConversionEnabled === 'boolean'
        ? stored.webpConversionEnabled
        : (configDefaults.webpConversionEnabled ?? DEFAULTS.webpConversionEnabled);
    const derivedDefaultChoice: OptimizationChoice =
      webpConversionEnabled === false
        ? 'original'
        : (configDefaults.defaultChoice ?? DEFAULTS.defaultChoice);

    return {
      defaultChoice: normaliseChoice(
        stored?.defaultChoice ?? configDefaults.defaultChoice,
        derivedDefaultChoice
      ),
      defaultMode: normaliseMode(
        stored?.defaultMode ?? configDefaults.defaultMode,
        DEFAULTS.defaultMode
      ),
      webpQuality: clampQuality(
        stored?.webpQuality ?? configDefaults.webpQuality ?? DEFAULTS.webpQuality
      ),
      jpegQuality: clampJpegQuality(
        stored?.jpegQuality ?? configDefaults.jpegQuality ?? DEFAULTS.jpegQuality
      ),
      pngCompressionLevel: clampPngCompression(
        stored?.pngCompressionLevel ??
          configDefaults.pngCompressionLevel ??
          DEFAULTS.pngCompressionLevel
      ),
      webpConversionEnabled,
      convertAnimatedGifs:
        typeof stored?.convertAnimatedGifs === 'boolean'
          ? stored.convertAnimatedGifs
          : (configDefaults.convertAnimatedGifs ?? DEFAULTS.convertAnimatedGifs),
    };
  }

  return {
    get,
    async set(partial: Partial<PluginSettings>): Promise<PluginSettings> {
      const current = await get();
      let defaultChoice =
        partial.defaultChoice !== undefined
          ? normaliseChoice(partial.defaultChoice, current.defaultChoice)
          : current.defaultChoice;
      let webpConversionEnabled =
        partial.webpConversionEnabled !== undefined
          ? Boolean(partial.webpConversionEnabled)
          : current.webpConversionEnabled;

      if (partial.defaultChoice !== undefined && partial.webpConversionEnabled === undefined) {
        webpConversionEnabled = defaultChoice !== 'original';
      } else if (
        partial.webpConversionEnabled !== undefined &&
        partial.defaultChoice === undefined
      ) {
        if (!webpConversionEnabled) {
          defaultChoice = 'original';
        } else if (defaultChoice === 'original') {
          defaultChoice = 'global';
        }
      }

      const next: PluginSettings = {
        defaultChoice,
        defaultMode:
          partial.defaultMode !== undefined
            ? normaliseMode(partial.defaultMode, current.defaultMode)
            : current.defaultMode,
        webpQuality:
          partial.webpQuality !== undefined
            ? clampQuality(partial.webpQuality, current.webpQuality)
            : current.webpQuality,
        jpegQuality:
          partial.jpegQuality !== undefined
            ? clampJpegQuality(partial.jpegQuality, current.jpegQuality)
            : current.jpegQuality,
        pngCompressionLevel:
          partial.pngCompressionLevel !== undefined
            ? clampPngCompression(partial.pngCompressionLevel, current.pngCompressionLevel)
            : current.pngCompressionLevel,
        webpConversionEnabled,
        convertAnimatedGifs:
          partial.convertAnimatedGifs !== undefined
            ? Boolean(partial.convertAnimatedGifs)
            : current.convertAnimatedGifs,
      };
      await getStore().set({ value: next });
      return next;
    },

    async ensureDefaults(): Promise<void> {
      const existing = await getStore().get({});
      if (existing == null) {
        const initial = await get();
        await getStore().set({ value: initial });
      }
    },
  };
};
