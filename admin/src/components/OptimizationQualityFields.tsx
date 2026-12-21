import React from 'react';
import { Field, Grid, TextInput } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import { getTranslationKey, type OptimizationSettings } from '../pluginId';
import { type QualityField } from '../utils/optimizationFields';

interface OptimizationQualityFieldsProps {
  value: Pick<OptimizationSettings, 'webpQuality' | 'jpegQuality' | 'pngCompressionLevel'>;
  fields: QualityField[];
  onChange: (patch: Partial<OptimizationSettings>) => void;
  disabled?: boolean;
  namePrefix?: string;
}

const QUALITY_FIELD_META: Record<
  QualityField,
  {
    name: string;
    labelKey: string;
    defaultLabel: string;
    prop: 'webpQuality' | 'jpegQuality' | 'pngCompressionLevel';
    min: number;
    max: number;
    round?: boolean;
  }
> = {
  webp: {
    name: 'webpQuality',
    labelKey: 'settings.global.webpQuality',
    defaultLabel: 'WebP quality',
    prop: 'webpQuality',
    min: 1,
    max: 100,
  },
  jpeg: {
    name: 'jpegQuality',
    labelKey: 'settings.global.jpegQuality',
    defaultLabel: 'JPEG quality',
    prop: 'jpegQuality',
    min: 1,
    max: 100,
  },
  png: {
    name: 'pngCompression',
    labelKey: 'settings.global.pngCompression',
    defaultLabel: 'PNG compression level',
    prop: 'pngCompressionLevel',
    min: 0,
    max: 9,
    round: true,
  },
};

export const OptimizationQualityFields = ({
  value,
  fields,
  onChange,
  disabled = false,
  namePrefix = '',
}: OptimizationQualityFieldsProps) => {
  const { formatMessage } = useIntl();

  return (
    <>
      {fields.map((field) => {
        const meta = QUALITY_FIELD_META[field];
        return (
          <Grid.Item key={field} col={6} xs={12} direction="column" alignItems="stretch">
            <Field.Root name={`${namePrefix}${meta.name}`}>
              <Field.Label>
                {formatMessage({
                  id: getTranslationKey(meta.labelKey),
                  defaultMessage: meta.defaultLabel,
                })}
              </Field.Label>
              <TextInput
                type="number"
                min={meta.min}
                max={meta.max}
                value={value[meta.prop]}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                  if (e.target.value === '') return;
                  const parsed = Number(e.target.value);
                  if (!Number.isFinite(parsed)) return;
                  const next = meta.round ? Math.round(parsed) : parsed;
                  onChange({ [meta.prop]: Math.min(meta.max, Math.max(meta.min, next)) });
                }}
                disabled={disabled}
              />
            </Field.Root>
          </Grid.Item>
        );
      })}
    </>
  );
};
