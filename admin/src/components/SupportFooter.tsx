import { Box, Flex, Typography } from '@strapi/design-system';

/**
 * One quiet line at the foot of the plugin page, below the tabs, so it never gets in the way of
 * the settings or a running migration.
 */
export const SupportFooter = () => (
  <Box paddingTop={8} paddingBottom={4}>
    <Flex justifyContent="center" gap={2} wrap="wrap">
      <Typography variant="pi" textColor="neutral500">
        Make Media Optimizer (forked from strapi-plugin-media-webp-convertor).
      </Typography>
    </Flex>
  </Box>
);
