import { Field, Radio } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import { getTranslationKey, type OptimizationChoice } from '../pluginId';

interface OptimizationChoicePickerProps {
  value: OptimizationChoice;
  onChange: (choice: OptimizationChoice) => void;
  disabled?: boolean;
}

const CHOICES: OptimizationChoice[] = ['original', 'global', 'custom'];

export const OptimizationChoicePicker = ({
  value,
  onChange,
  disabled = false,
}: OptimizationChoicePickerProps) => {
  const { formatMessage } = useIntl();

  return (
    <Field.Root name="optimizationChoice">
      <Radio.Group
        value={value}
        onValueChange={(nextValue: string) => onChange(nextValue as OptimizationChoice)}
        disabled={disabled}
      >
        {CHOICES.map((choice) => (
          <Radio.Item key={choice} value={choice} id={`optimizer-choice-${choice}`}>
            {formatMessage({ id: getTranslationKey(`choice.${choice}`) })}
          </Radio.Item>
        ))}
      </Radio.Group>
    </Field.Root>
  );
};
