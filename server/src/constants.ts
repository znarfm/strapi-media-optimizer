export const PLUGIN_NAME = 'media-optimizer' as const;
export const SETTINGS_STORE_KEY = 'settings' as const;
export const FILE_MODEL_UID = 'plugin::upload.file' as const;
export const SHARP_LIMIT_INPUT_PIXELS = 100_000_000;

export type OptimizationChoice = 'original' | 'global' | 'custom';
export type OptimizationMode = 'webp' | 'compress';

export const OPTIMIZATION_CHOICES: OptimizationChoice[] = ['original', 'global', 'custom'];
export const OPTIMIZATION_MODES: OptimizationMode[] = ['webp', 'compress'];

export interface OptimizationSettings {
  mode: OptimizationMode;
  webpQuality: number;
  jpegQuality: number;
  pngCompressionLevel: number;
  maxWidth: number;
  maxHeight: number;
}

export interface ResolvedOptimization {
  skip: boolean;
  mode?: OptimizationMode;
  settings?: OptimizationSettings;
}
