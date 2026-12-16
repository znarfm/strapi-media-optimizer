import { afterAll, describe, expect, it, vi } from 'vitest';
import { installUploadServiceGuard } from '../src/upload-service-guard';
import { UploadRejectedError } from '../src/middlewares/upload-rejection';
import { DEFAULT_ALLOWED_EXTENSIONS } from '../src/middlewares/file-type-policy';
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
  pdfValidationEnabled: true,
  maxSvgSizeMb: 5,
  blockPdfActiveContent: true,
  fileTypePolicyEnabled: true,
  allowedFileExtensions: [...DEFAULT_ALLOWED_EXTENSIONS],
  blockMultipleExtensions: true,
  randomizeStoredFilenames: false,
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
  it('validates uploads before delegating to the core upload service', async () => {
    const originalUpload = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'ok');
    const uploadService = { upload: originalUpload };
    const { strapi, logs } = makeFakeStrapi(uploadService);
    installUploadServiceGuard(strapi);
    const guarded = uploadService as any;

    const bad = files.make('evil.svg', 'image/svg+xml', fx.svg.script);
    await expect(
      guarded.upload({ data: { fileInfo: [{ name: 'evil.svg' }] }, files: [bad] })
    ).rejects.toBeInstanceOf(UploadRejectedError);
    expect(originalUpload).not.toHaveBeenCalled();

    const clean = files.make('notes.csv', 'text/csv', fx.CSV);
    const result = await guarded.upload({
      data: { fileInfo: [{ name: 'notes.csv' }] },
      files: [clean],
    });
    expect(result).toBe('ok');
    expect(originalUpload).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalled();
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

    const bad = files.make('evil.svg', 'image/svg+xml', fx.svg.script);
    await expect(guarded.replace(1, { data: { fileInfo: {} }, file: bad })).rejects.toBeInstanceOf(
      UploadRejectedError
    );
    expect(originalReplace).not.toHaveBeenCalled();
  });

  it('escapes control characters in rejected filenames written to logs', async () => {
    const originalUpload = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'ok');
    const uploadService = { upload: originalUpload };
    const { strapi, logs } = makeFakeStrapi(uploadService);
    installUploadServiceGuard(strapi);
    const guarded = uploadService as any;
    const bad = files.make('bad\nname.exe', 'application/octet-stream', fx.WINDOWS_EXE);
    await expect(guarded.upload({ data: { fileInfo: [] }, files: [bad] })).rejects.toBeInstanceOf(
      UploadRejectedError
    );
    const messages = logs.warn.mock.calls.map((c) => String(c[0]));
    expect(messages.join('\n')).not.toContain('bad\nname');
    expect(messages.join('\n')).toContain('\\u000a');
  });
});
