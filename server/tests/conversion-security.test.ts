import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import * as https from 'node:https';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  assertSafeRemoteUrl,
  downloadRemoteBuffer,
  readSafeLocalBuffer,
  resolveSafeRemoteUrl,
} from '../src/services/conversion';
import conversionServiceFactory from '../src/services/conversion';
import * as hostSharp from '../src/host-sharp';
import { resolveSafeUploadPath } from '../src/services/local-migration';
import conversionControllerFactory from '../src/controllers/conversion';

vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  return { ...actual, request: vi.fn<typeof actual.request>() };
});

type FakeResponse = {
  status: number;
  body?: string;
  headers?: Record<string, string>;
};

function stubHttpsResponses(...responses: FakeResponse[]) {
  const queue = [...responses];
  const requestMock = vi.mocked(https.request);
  requestMock.mockImplementation(((options: unknown, callback: (res: any) => void) => {
    const req = new EventEmitter() as any;
    req.end = () => {
      const next = queue.shift();
      if (!next) throw new Error('unexpected HTTPS request');
      const stream = Readable.from(next.body ? [Buffer.from(next.body)] : []) as any;
      stream.statusCode = next.status;
      stream.headers = next.headers ?? {};
      void options;
      queueMicrotask(() => callback(stream));
    };
    req.destroy = vi.fn<() => void>();
    return req;
  }) as any);
  return requestMock;
}

describe('conversion remote URL safety', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    'http://localhost/file.png',
    'http://127.0.0.1/file.png',
    'http://10.0.0.1/file.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/file.png',
    'http://[::ffff:127.0.0.1]/file.png',
    'http://[::ffff:7f00:1]/file.png',
    'http://[0:0:0:0:0:ffff:7f00:1]/file.png',
    'http://[::127.0.0.1]/file.png',
    'http://[64:ff9b::127.0.0.1]/file.png',
    'http://[64:ff9b:1::1]/file.png',
    'http://[100::1]/file.png',
    'http://[2001:10::1]/file.png',
    'http://[2001:20::1]/file.png',
    'http://[fe80::1]/file.png',
    'http://user:pass@example.com/file.png',
    'file:///etc/passwd',
  ])('rejects unsafe URL %s', async (url) => {
    await expect(assertSafeRemoteUrl(url)).rejects.toThrow(
      /invalid|private|internal|http|credentials|resolve/i
    );
  });

  it('accepts a public IP literal', async () => {
    const url = await assertSafeRemoteUrl('https://8.8.8.8/image.png');
    expect(url.hostname).toBe('8.8.8.8');
  });

  it('resolves the validated address for pinning', async () => {
    const target = await resolveSafeRemoteUrl('https://8.8.8.8/image.png');
    expect(target.address).toBe('8.8.8.8');
    expect(target.family).toBe(4);
  });

  it('pins the validated address in the connection lookup', async () => {
    const requestMock = stubHttpsResponses({ status: 200, body: 'ok' });
    await downloadRemoteBuffer('https://8.8.8.8/image.png', 100);
    const options = requestMock.mock.calls[0]?.[0] as unknown as {
      lookup: (host: string, opts: unknown, cb: (...args: unknown[]) => void) => void;
    };
    const callback = vi.fn<(...args: unknown[]) => void>();
    options.lookup('rebind.example', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, '8.8.8.8', 4);
  });

  it('rejects responses over the maximum size', async () => {
    stubHttpsResponses({ status: 200, body: 'x'.repeat(1024) });
    await expect(downloadRemoteBuffer('https://8.8.8.8/image.png', 100)).rejects.toThrow(
      /maximum allowed size/i
    );
  });

  it('rejects redirects to private addresses', async () => {
    stubHttpsResponses({
      status: 302,
      headers: { location: 'http://127.0.0.1/secret' },
    });
    await expect(downloadRemoteBuffer('https://8.8.8.8/image.png', 100)).rejects.toThrow(
      /private or internal/i
    );
  });
});

describe('conversion controller', () => {
  it('handles undefined request body and rounds float quality', async () => {
    const convertBatch = vi.fn<
      (ids: number[], quality: number, mimes: string[]) => Promise<Record<string, unknown>>
    >(async () => ({
      converted: 1,
      failed: 0,
      errors: [],
      originalKB: 100,
      newKB: 50,
      savedKB: 50,
    }));
    const strapi = {
      plugin: () => ({
        service: (name: string) =>
          name === 'conversion'
            ? { convertBatch }
            : {
                get: vi.fn<() => Promise<{ webpQuality: number }>>(async () => ({
                  webpQuality: 82,
                })),
              },
      }),
    } as any;
    const ctrl = conversionControllerFactory({ strapi });

    const emptyCtx: any = { request: {} };
    await ctrl.convertBatch(emptyCtx);
    expect(emptyCtx.status).toBe(400);

    const floatCtx: any = { request: { body: { fileIds: [1], quality: 82.6 } } };
    await ctrl.convertBatch(floatCtx);
    expect(convertBatch).toHaveBeenCalledWith([1], 83, []);

    const badIdsCtx: any = { request: { body: { fileIds: [true, 1.5, 'abc', -1] } } };
    await ctrl.convertBatch(badIdsCtx);
    expect(badIdsCtx.status).toBe(400);

    const errStrapi = {
      log: { error: vi.fn<(...args: unknown[]) => void>() },
      plugin: () => ({
        service: () => ({
          getStats: async () => {
            throw new Error('SELECT password FROM secret_table');
          },
        }),
      }),
    } as any;
    const errCtrl = conversionControllerFactory({ strapi: errStrapi });
    const errCtx: any = {};
    await errCtrl.stats(errCtx);
    expect(errCtx.status).toBe(500);
    expect(errCtx.body.error.message).toBe('Failed to get stats');
  });
});

describe('local upload path safety', () => {
  it('blocks reads outside public/uploads, symlinks, and oversized files', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mo-sec-'));
    try {
      const publicDir = path.join(tmp, 'public');
      const uploadsDir = path.join(publicDir, 'uploads');
      await fs.mkdir(uploadsDir, { recursive: true });
      const outside = path.join(tmp, 'secret.txt');
      await fs.writeFile(outside, 'secret');
      const inPublic = path.join(publicDir, 'robots.txt');
      await fs.writeFile(inPublic, 'User-agent: *');
      const okFile = path.join(uploadsDir, 'ok.png');
      await fs.writeFile(okFile, '12345');
      const link = path.join(uploadsDir, 'link.png');
      await fs.symlink(outside, link);

      await expect(readSafeLocalBuffer('/robots.txt', publicDir, 100)).rejects.toThrow(/invalid/i);
      await expect(readSafeLocalBuffer('/uploads/link.png', publicDir, 100)).rejects.toThrow(
        /invalid/i
      );
      await expect(readSafeLocalBuffer('/uploads/ok.png', publicDir, 3)).rejects.toThrow(
        /maximum allowed size/i
      );
      expect((await readSafeLocalBuffer('/uploads/ok.png', publicDir, 100)).toString()).toBe(
        '12345'
      );

      expect(await resolveSafeUploadPath(publicDir, 'link.png')).toEqual({ reason: 'unsafe' });
      expect(await resolveSafeUploadPath(publicDir, 'missing.png')).toEqual({ reason: 'missing' });
      expect(await resolveSafeUploadPath(publicDir, 'ok.png')).toEqual({
        path: await fs.realpath(okFile),
      });
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('batch conversion animated GIF handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips animated GIFs when convertAnimatedGifs is false and converts when true', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mo-gif-'));
    try {
      const publicDir = path.join(tmp, 'public');
      const uploadsDir = path.join(publicDir, 'uploads');
      await fs.mkdir(uploadsDir, { recursive: true });
      await fs.writeFile(path.join(uploadsDir, 'anim.gif'), Buffer.from('GIF89a'));

      const fakeSharp = vi.fn<() => unknown>(() => {
        const chain = {
          metadata: async () => ({ format: 'gif', pages: 3 }),
          rotate: () => chain,
          keepIccProfile: () => chain,
          webp: () => chain,
          toBuffer: async () => Buffer.from('RIFFWEBPVP8 '),
        };
        return chain;
      });
      vi.spyOn(hostSharp, 'getSharp').mockReturnValue(fakeSharp as any);

      const upload = vi.fn<(f: any) => Promise<void>>(async (f) => {
        f.url = `/uploads/${f.name}`;
      });
      const del = vi.fn<() => Promise<void>>(async () => {});
      const update = vi.fn<() => Promise<unknown>>(async () => ({}));
      const findMany = vi.fn<() => Promise<unknown[]>>(async () => [
        {
          id: 10,
          name: 'anim.gif',
          url: '/uploads/anim.gif',
          mime: 'image/gif',
          size: 50,
          ext: '.gif',
          hash: 'anim',
          formats: null,
        },
      ]);

      let convertAnimatedGifs = false;
      const strapi = {
        dirs: { static: { public: publicDir } },
        config: { get: () => undefined },
        db: { query: () => ({ findMany, update }) },
        plugin: (name: string) =>
          name === 'upload'
            ? { provider: { upload, delete: del } }
            : { service: () => ({ get: async () => ({ convertAnimatedGifs }) }) },
      } as any;

      const service = conversionServiceFactory({ strapi });
      const skippedRes = await service.convertBatch([10], 80);
      expect(skippedRes.converted).toBe(0);
      expect(skippedRes.failed).toBe(0);
      expect(upload).not.toHaveBeenCalled();

      convertAnimatedGifs = true;
      const convertedRes = await service.convertBatch([10], 80);
      expect(convertedRes.converted).toBe(1);
      expect(convertedRes.failed).toBe(0);
      expect(upload).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
