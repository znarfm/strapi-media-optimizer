import type { Core } from '@strapi/strapi';
import { PLUGIN_NAME } from './constants';
import { processUploadFileList, type UploadFile } from './middlewares/upload-transform-helpers';

type UploadService = {
  upload: (
    args: { data?: Record<string, unknown>; files?: UploadFile | UploadFile[] },
    opts?: unknown
  ) => Promise<unknown>;
  replace?: (
    id: string | number,
    args: { data?: Record<string, unknown>; file?: UploadFile },
    opts?: unknown
  ) => Promise<unknown>;
};

const guardedServices = new WeakSet<object>();

/**
 * Enforce upload policy and conversion inside the core upload service.
 *
 * The plugin used to install a global Koa middleware before the router. That ran expensive file
 * reading, Sharp conversion, and PDF/SVG scanning before route authentication and skipped every
 * path that did not match its multipart URL list (notably upload-from-URLs). Wrapping the service
 * runs after each route's authentication and permission checks and covers every caller:
 * multipart uploads, replacements, content API uploads, and URL imports.
 */
export function installUploadServiceGuard(strapi: Core.Strapi) {
  const plugin = strapi.plugin('upload') as
    | { service?: (name: string) => UploadService }
    | undefined;
  const service = plugin?.service?.('upload');
  if (!service || typeof service.upload !== 'function') {
    strapi.log.warn(
      `[${PLUGIN_NAME}] Upload service "upload" is unavailable; upload validation is not active.`
    );
    return;
  }
  if (guardedServices.has(service)) return;
  guardedServices.add(service);

  const originalUpload = service.upload.bind(service);
  service.upload = async function guardedUpload(args, opts) {
    if (args?.files) {
      const ctx = { request: { body: args.data ?? {} } };
      await processUploadFileList(args.files, ctx, strapi);
    }
    return originalUpload(args, opts);
  };

  if (typeof service.replace === 'function') {
    const originalReplace = service.replace.bind(service);
    service.replace = async function guardedReplace(id, args, opts) {
      if (args?.file) {
        const ctx = { request: { body: args.data ?? {} } };
        await processUploadFileList(args.file, ctx, strapi);
      }
      return originalReplace(id, args, opts);
    };
  }
}
