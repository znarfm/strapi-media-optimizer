import {
  OPTIMIZATION_CHOICES,
  OPTIMIZATION_MODES,
  type OptimizationChoice,
  type OptimizationMode,
} from '../constants';

/**
 * There is deliberately no upload size setting here.
 *
 * The size ceiling is the host project's own — `strapi::body`'s `formidable.maxFileSize`, or
 * `plugin::upload.sizeLimit` — resolved at runtime by `middlewares/upload-size.ts`.
 */
export default {
  default: {
    defaultMode: 'webp' as OptimizationMode,
    webpQuality: 82,
    jpegQuality: 80,
    pngCompressionLevel: 9,
    webpConversionEnabled: true,
    convertAnimatedGifs: false,
  },
  validator(config: {
    defaultChoice?: unknown;
    defaultMode?: unknown;
    webpQuality?: number;
    jpegQuality?: number;
    pngCompressionLevel?: number;
    webpConversionEnabled?: boolean;
    convertAnimatedGifs?: boolean;
  }) {
    if (config.defaultChoice !== undefined) {
      if (
        typeof config.defaultChoice !== 'string' ||
        !OPTIMIZATION_CHOICES.includes(config.defaultChoice as OptimizationChoice)
      ) {
        throw new Error(
          `plugin config defaultChoice must be one of: ${OPTIMIZATION_CHOICES.join(', ')}`
        );
      }
    }
    if (config.defaultMode !== undefined) {
      if (
        typeof config.defaultMode !== 'string' ||
        !OPTIMIZATION_MODES.includes(config.defaultMode as OptimizationMode)
      ) {
        throw new Error(
          `plugin config defaultMode must be one of: ${OPTIMIZATION_MODES.join(', ')}`
        );
      }
    }
    if (config.webpQuality !== undefined) {
      const q = Number(config.webpQuality);
      if (Number.isNaN(q) || q < 1 || q > 100) {
        throw new Error('plugin config webpQuality must be between 1 and 100');
      }
    }
    if (config.jpegQuality !== undefined) {
      const q = Number(config.jpegQuality);
      if (Number.isNaN(q) || q < 1 || q > 100) {
        throw new Error('plugin config jpegQuality must be between 1 and 100');
      }
    }
    if (config.pngCompressionLevel !== undefined) {
      const level = Number(config.pngCompressionLevel);
      if (Number.isNaN(level) || level < 0 || level > 9) {
        throw new Error('plugin config pngCompressionLevel must be between 0 and 9');
      }
    }
  },
};
