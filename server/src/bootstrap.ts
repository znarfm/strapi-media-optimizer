import type { Core } from '@strapi/strapi';
import { PLUGIN_NAME } from './constants';
import { formatBytes, resolveUploadLimit } from './middlewares/upload-size';
import { installUploadServiceGuard } from './upload-service-guard';

function reportUploadLimit(strapi: Core.Strapi) {
  try {
    const limit = resolveUploadLimit(strapi);
    strapi.log.info(
      `[${PLUGIN_NAME}] Maximum upload size ${formatBytes(limit.bytes)}, inherited from ${limit.source}.`
    );
  } catch {
    /* advisory only */
  }
}

export default async ({ strapi }: { strapi: Core.Strapi }) => {
  await strapi.plugin(PLUGIN_NAME).service('settings').ensureDefaults();
  reportUploadLimit(strapi);

  installUploadServiceGuard(strapi);
};
