import type { OptimizationMode } from '../pluginId';

export type QualityField = 'webp' | 'jpeg' | 'png';

export const getImageFormatFromName = (name?: string): QualityField | 'other' => {
  const ext = name?.split('.').pop()?.toLowerCase();

  if (ext === 'webp') {
    return 'webp';
  }

  if (ext === 'jpg' || ext === 'jpeg') {
    return 'jpeg';
  }

  if (ext === 'png') {
    return 'png';
  }

  return 'other';
};

export const getQualityFieldsForMode = (
  mode: OptimizationMode,
  assetName?: string
): QualityField[] => {
  if (mode === 'webp') {
    return ['webp'];
  }

  const format = getImageFormatFromName(assetName);

  if (format === 'webp' || format === 'jpeg' || format === 'png') {
    return [format];
  }

  return ['jpeg'];
};

export const computeResizePatch = (
  dimension: 'width' | 'height',
  value: number | undefined,
  aspectRatio: number | null
): { maxWidth?: number; maxHeight?: number } => {
  if (value === undefined || Number.isNaN(value) || value <= 0) {
    if (aspectRatio) return { maxWidth: 0, maxHeight: 0 };
    return dimension === 'width' ? { maxWidth: 0 } : { maxHeight: 0 };
  }

  const next = Math.max(1, value);
  if (!aspectRatio) {
    return dimension === 'width' ? { maxWidth: next } : { maxHeight: next };
  }

  return dimension === 'width'
    ? { maxWidth: next, maxHeight: Math.max(1, Math.round(next / aspectRatio)) }
    : { maxHeight: next, maxWidth: Math.max(1, Math.round(next * aspectRatio)) };
};
