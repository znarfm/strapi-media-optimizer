import { Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import {
  getTranslationKey,
  type AssetOptimizationPreference,
  type GlobalOptimizationSettings,
} from '../pluginId';
import { getGlobalSettings } from '../utils/uploadAssetStore';

interface AssetOptimizationLabelProps {
  preference: AssetOptimizationPreference;
}

const getModeLabelKey = (mode: GlobalOptimizationSettings['defaultMode']) =>
  getTranslationKey(`settings.mode.${mode}`);

export const AssetOptimizationLabel = ({ preference }: AssetOptimizationLabelProps) => {
  const { formatMessage } = useIntl();
  const globalSettings = getGlobalSettings();

  let label = '';

  if (preference.choice === 'original') {
    label = formatMessage({ id: getTranslationKey('choice.original') });
  } else if (preference.choice === 'global') {
    label = formatMessage(
      { id: getTranslationKey('upload.mode.footer.global') },
      { mode: formatMessage({ id: getModeLabelKey(globalSettings.defaultMode) }) }
    );
  } else if (preference.custom) {
    label = formatMessage(
      { id: getTranslationKey('upload.mode.footer.custom') },
      { mode: formatMessage({ id: getModeLabelKey(preference.custom.mode) }) }
    );
  }

  if (!label) {
    return null;
  }

  return (
    <Typography
      variant="pi"
      fontWeight="semiBold"
      textColor="primary600"
      data-optimizer-mode-label="true"
    >
      {label}
    </Typography>
  );
};
