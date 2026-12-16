import { afterAll, describe, expect, it, vi } from 'vitest';
import { installUploadServiceGuard } from '../src/upload-service-guard';
import { UploadRejectedError } from '../src/middlewares/upload-rejection';
import * as fx from './fixtures';

const files = fx.createFileFactory();
afterAll(() => files.cleanup());

const settings = {
  defaultChoice: 'global' as const,
  defaultMode: 'webp' as const,
  webpQuality: 82,
  jpegQuality: 80,
  pngCompressionLevel: 9,
  webpConversionEnabled: true,
  convertAnimatedGifs: false,
};

function makeFakeStrapi(uploadService: Record<string, unknown>) {
  type LogFn = (...args: unknown[]) => void;
  const logs = {
    warn: vi.fn<LogFn>(),
    error: vi.fn<LogFn>(),
    info: vi.fn<LogFn>(),
  };
  const strapi = {
    plugin: (name: string) => {
      if (name === 'upload')
        return { service: (service: string) => (service === 'upload' ? uploadService : undefined) };
      if (name === 'media-optimizer') {
        return {
          service: (service: string) =>
            service === 'settings' ? { get: async () => settings } : undefined,
        };
      }
      return undefined;
    },
    log: logs,
  } as never;
  return { strapi, logs };
}

describe('upload service guard', () => {
  it('optimizes raster images and passes non-images through before delegating', async () => {
    const originalUpload = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'ok');
    const uploadService = { upload: originalUpload };
    const { strapi } = makeFakeStrapi(uploadService);
    installUploadServiceGuard(strapi);
    const guarded = uploadService as any;

    const badWebp = files.make('fake.webp', 'image/webp', Buffer.from('not-a-webp'));
    await expect(
      guarded.upload({ data: { fileInfo: [{ name: 'fake.webp' }] }, files: [badWebp] })
    ).rejects.toBeInstanceOf(UploadRejectedError);
    expect(originalUpload).not.toHaveBeenCalled();

    const csv = files.make('notes.csv', 'text/csv', fx.CSV);
    const result = await guarded.upload({
      data: { fileInfo: [{ name: 'notes.csv' }] },
      files: [csv],
    });
    expect(result).toBe('ok');
    expect(originalUpload).toHaveBeenCalledTimes(1);
  });

  it('validates replacements before delegating', async () => {
    const originalReplace = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'replaced');
    const uploadService = {
      upload: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
      replace: originalReplace,
    };
    const { strapi } = makeFakeStrapi(uploadService);
    installUploadServiceGuard(strapi);
    const guarded = uploadService as any;

    const badWebp = files.make('fake.webp', 'image/webp', Buffer.from('not-a-webp'));
    await expect(
      guarded.replace(1, { data: { fileInfo: {} }, file: badWebp })
    ).rejects.toBeInstanceOf(UploadRejectedError);
    expect(originalReplace).not.toHaveBeenCalled();
  });
});
