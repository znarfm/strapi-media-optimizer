import React from 'react';
import { Field, Grid, TextInput } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import { computeResizePatch } from '../utils/optimizationFields';

import { getTranslationKey, type OptimizationSettings } from '../pluginId';

interface OptimizationResizeFieldsProps {
  value: Pick<OptimizationSettings, 'maxWidth' | 'maxHeight'>;
  sourceWidth?: number;
  sourceHeight?: number;
  onChange: (patch: Partial<OptimizationSettings>) => void;
  disabled?: boolean;
  namePrefix?: string;
}

export const OptimizationResizeFields = ({
  value,
  sourceWidth,
  sourceHeight,
  onChange,
  disabled = false,
  namePrefix = '',
}: OptimizationResizeFieldsProps) => {
  const { formatMessage } = useIntl();

  const aspectRatio =
    sourceWidth && sourceHeight && sourceHeight > 0 ? sourceWidth / sourceHeight : null;

  const handleChange = (dimension: 'width' | 'height', rawValue: string) => {
    const parsed = rawValue.trim() === '' ? undefined : Number(rawValue);
    onChange(computeResizePatch(dimension, parsed, aspectRatio));
  };

  return (
    <>
      <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
        <Field.Root name={`${namePrefix}maxWidth`}>
          <Field.Label>
            {formatMessage({
              id: getTranslationKey('settings.resize.width'),
              defaultMessage: 'Width (px)',
            })}
          </Field.Label>
          <TextInput
            type="number"
            min={1}
            value={value.maxWidth || ''}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              handleChange('width', e.target.value)
            }
            disabled={disabled}
          />
        </Field.Root>
      </Grid.Item>

      <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
        <Field.Root name={`${namePrefix}maxHeight`}>
          <Field.Label>
            {formatMessage({
              id: getTranslationKey('settings.resize.height'),
              defaultMessage: 'Height (px)',
            })}
          </Field.Label>
          <TextInput
            type="number"
            min={1}
            value={value.maxHeight || ''}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              handleChange('height', e.target.value)
            }
            disabled={disabled}
          />
        </Field.Root>
      </Grid.Item>
    </>
  );
};
