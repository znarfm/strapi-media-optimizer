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

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = parseFiniteNumber(value);
  if (n === null) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normaliseEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback;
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
      defaultChoice: normaliseEnum(
        stored?.defaultChoice ?? configDefaults.defaultChoice,
        OPTIMIZATION_CHOICES,
        derivedDefaultChoice
      ),
      defaultMode: normaliseEnum(
        stored?.defaultMode ?? configDefaults.defaultMode,
        OPTIMIZATION_MODES,
        DEFAULTS.defaultMode
      ),
      webpQuality: clampInt(
        stored?.webpQuality ?? configDefaults.webpQuality ?? DEFAULTS.webpQuality,
        SETTINGS_LIMITS.minWebpQuality,
        SETTINGS_LIMITS.maxWebpQuality,
        DEFAULTS.webpQuality
      ),
      jpegQuality: clampInt(
        stored?.jpegQuality ?? configDefaults.jpegQuality ?? DEFAULTS.jpegQuality,
        SETTINGS_LIMITS.minJpegQuality,
        SETTINGS_LIMITS.maxJpegQuality,
        DEFAULTS.jpegQuality
      ),
      pngCompressionLevel: clampInt(
        stored?.pngCompressionLevel ??
          configDefaults.pngCompressionLevel ??
          DEFAULTS.pngCompressionLevel,
        SETTINGS_LIMITS.minPngCompressionLevel,
        SETTINGS_LIMITS.maxPngCompressionLevel,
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
          ? normaliseEnum(partial.defaultChoice, OPTIMIZATION_CHOICES, current.defaultChoice)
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
            ? normaliseEnum(partial.defaultMode, OPTIMIZATION_MODES, current.defaultMode)
            : current.defaultMode,
        webpQuality:
          partial.webpQuality !== undefined
            ? clampInt(
                partial.webpQuality,
                SETTINGS_LIMITS.minWebpQuality,
                SETTINGS_LIMITS.maxWebpQuality,
                current.webpQuality
              )
            : current.webpQuality,
        jpegQuality:
          partial.jpegQuality !== undefined
            ? clampInt(
                partial.jpegQuality,
                SETTINGS_LIMITS.minJpegQuality,
                SETTINGS_LIMITS.maxJpegQuality,
                current.jpegQuality
              )
            : current.jpegQuality,
        pngCompressionLevel:
          partial.pngCompressionLevel !== undefined
            ? clampInt(
                partial.pngCompressionLevel,
                SETTINGS_LIMITS.minPngCompressionLevel,
                SETTINGS_LIMITS.maxPngCompressionLevel,
                current.pngCompressionLevel
              )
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
