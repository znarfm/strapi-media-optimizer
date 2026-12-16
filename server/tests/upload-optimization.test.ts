import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  extractFilePreference,
  resolveFileOptimization,
  setFileInfoName,
  stripOptimizerFieldsFromFileInfo,
} from '../src/middlewares/upload-preferences';
import { isImageFile, optimizeRasterUpload } from '../src/middlewares/upload-transform-helpers';
import type { PluginSettings } from '../src/services/settings';
import * as fx from './fixtures';

const files = fx.createFileFactory();
afterAll(() => files.cleanup());

const baseSettings: PluginSettings = {
  defaultChoice: 'global',
  defaultMode: 'webp',
  webpQuality: 82,
  jpegQuality: 80,
  pngCompressionLevel: 9,
  webpConversionEnabled: true,
  convertAnimatedGifs: false,
};

describe('extractFilePreference', () => {
  it('matches by assetId in imageOptimizerPreferences', () => {
    const ctx = {
      request: {
        body: {
          imageOptimizerPreferences: JSON.stringify([
            {
              assetId: 'id-1',
              fileName: 'photo.jpg',
              preference: { choice: 'original' },
            },
            {
              assetId: 'id-2',
              fileName: 'banner.png',
              preference: {
                choice: 'custom',
                custom: { mode: 'compress', pngCompressionLevel: 6 },
              },
            },
          ]),
          fileInfo: [JSON.stringify({ name: 'banner.png', optimizerAssetId: 'id-2' })],
        },
      },
    };

    const pref = extractFilePreference(ctx, 0, 'banner.png');
    expect(pref.choice).toBe('custom');
    expect(pref.custom).toEqual({ mode: 'compress', pngCompressionLevel: 6 });
  });

  it('matches by fileIndex and fileName when assetId is absent', () => {
    const ctx = {
      request: {
        body: {
          imageOptimizerPreferences: JSON.stringify([
            { fileName: 'first.jpg', preference: { choice: 'original' } },
            { fileName: 'second.png', preference: { choice: 'global' } },
          ]),
        },
      },
    };

    expect(extractFilePreference(ctx, 1, 'second.png').choice).toBe('global');
    expect(extractFilePreference(ctx, 99, 'FIRST.JPG').choice).toBe('original');
  });

  it('parses request metadata once across many files', () => {
    const preferences = Array.from({ length: 200 }, (_, i) => ({
      assetId: `id-${i}`,
      fileName: `f${i}.png`,
      preference: { choice: 'global' },
    }));
    const fileInfo = preferences.map((p) =>
      JSON.stringify({ name: p.fileName, optimizerAssetId: p.assetId })
    );
    const ctx = {
      request: {
        body: {
          data: JSON.stringify({ imageOptimizerPreferences: preferences, fileInfo }),
          fileInfo,
        },
      },
    };
    const spy = vi.spyOn(JSON, 'parse');
    spy.mockClear();
    for (let i = 0; i < preferences.length; i++) {
      expect(extractFilePreference(ctx, i, `f${i}.png`).choice).toBe('global');
    }
    expect(spy.mock.calls.length).toBeLessThan(1000);
    spy.mockRestore();
  });

  it('updates fileInfo names in memory and flushes data once', () => {
    const ctx = {
      request: {
        body: {
          data: JSON.stringify({ fileInfo: [{ name: 'a.png' }, { name: 'b.png' }] }),
          fileInfo: [{ name: 'a.png' }, { name: 'b.png' }],
        },
      },
    };
    setFileInfoName(ctx, 0, { originalFilename: 'a.webp' });
    setFileInfoName(ctx, 1, { originalFilename: 'b.webp' });
    expect((ctx.request.body.fileInfo as any[])[0].name).toBe('a.webp');
    expect((ctx.request.body.fileInfo as any[])[1].name).toBe('b.webp');
    const parsedData = JSON.parse(ctx.request.body.data as string);
    expect(parsedData.fileInfo[0].name).toBe('a.webp');
    expect(parsedData.fileInfo[1].name).toBe('b.webp');
  });

  it('falls back to inline fileInfo optimization fields', () => {
    const ctx = {
      request: {
        body: {
          fileInfo: JSON.stringify({
            name: 'hero.jpg',
            optimizationChoice: 'custom',
            optimizationCustom: {
              mode: 'compress',
              jpegQuality: 65,
              maxWidth: 800,
              maxHeight: 600,
            },
          }),
        },
      },
    };

    const pref = extractFilePreference(ctx, 0, 'hero.jpg');
    expect(pref.choice).toBe('custom');
    expect(pref.custom).toEqual({
      mode: 'compress',
      jpegQuality: 65,
      maxWidth: 800,
      maxHeight: 600,
    });
  });
});

describe('stripOptimizerFieldsFromFileInfo', () => {
  it('removes plugin-only keys from fileInfo and deletes imageOptimizerPreferences', () => {
    const ctx = {
      request: {
        body: {
          imageOptimizerPreferences: '[]',
          fileInfo: [
            JSON.stringify({
              name: 'photo.jpg',
              alternativeText: 'alt',
              optimizationChoice: 'custom',
              optimizationCustom: { mode: 'webp' },
              optimizerAssetId: 'abc',
            }),
          ],
        },
      },
    };

    stripOptimizerFieldsFromFileInfo(ctx);
    expect((ctx.request.body as Record<string, unknown>).imageOptimizerPreferences).toBeUndefined();
    const cleaned = JSON.parse(ctx.request.body.fileInfo[0]);
    expect(cleaned).toEqual({ name: 'photo.jpg', alternativeText: 'alt' });
  });
});

describe('resolveFileOptimization', () => {
  it('skips when choice is original', () => {
    expect(resolveFileOptimization({ choice: 'original' }, baseSettings)).toEqual({ skip: true });
  });

  it('uses global settings when choice is global', () => {
    const resolved = resolveFileOptimization(
      { choice: 'global' },
      {
        ...baseSettings,
        defaultMode: 'compress',
        jpegQuality: 75,
      }
    );
    expect(resolved).toEqual({
      skip: false,
      mode: 'compress',
      settings: {
        mode: 'compress',
        webpQuality: 82,
        jpegQuality: 75,
        pngCompressionLevel: 9,
        maxWidth: 0,
        maxHeight: 0,
      },
    });
  });

  it('merges custom settings with global defaults and clamps values', () => {
    const resolved = resolveFileOptimization(
      {
        choice: 'custom',
        custom: {
          mode: 'compress',
          jpegQuality: 150,
          pngCompressionLevel: -2,
          maxWidth: 1200,
          maxHeight: 800,
        },
      },
      baseSettings
    );
    expect(resolved).toEqual({
      skip: false,
      mode: 'compress',
      settings: {
        mode: 'compress',
        webpQuality: 82,
        jpegQuality: 100,
        pngCompressionLevel: 0,
        maxWidth: 1200,
        maxHeight: 800,
      },
    });
  });

  it('respects webpConversionEnabled: false when no explicit choice is provided', () => {
    const resolved = resolveFileOptimization({}, { ...baseSettings, webpConversionEnabled: false });
    expect(resolved).toEqual({ skip: true });
  });
});

describe('isImageFile', () => {
  it('does not classify SVG as a raster conversion candidate', async () => {
    const svgByMime = files.make('icon.svg', 'image/svg+xml', fx.svg.clean);
    expect(await isImageFile(svgByMime)).toBe(false);
    const svgUndeclared = files.make('icon.svg', 'application/octet-stream', fx.svg.clean);
    expect(await isImageFile(svgUndeclared)).toBe(false);
  });
});

describe('optimizeRasterUpload', () => {
  const fakeStrapi = {
    log: {
      error: vi.fn<(...args: unknown[]) => void>(),
      warn: vi.fn<(...args: unknown[]) => void>(),
      info: vi.fn<(...args: unknown[]) => void>(),
      debug: vi.fn<(...args: unknown[]) => void>(),
    },
    dirs: { app: { root: process.cwd() } },
  } as never;

  it('converts PNG to WebP and updates filename & mimetype', async () => {
    // Check if sharp is resolvable in this workspace; skip only if not installed locally
    let sharpAvailable = true;
    try {
      require.resolve('sharp');
    } catch {
      sharpAvailable = false;
    }
    if (!sharpAvailable) return;

    const sharp = require('sharp');
    const pngBuf = await sharp({
      create: { width: 100, height: 80, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const file = files.make('sample.png', 'image/png', pngBuf);
    file.detectedMimeType = 'image/png';
    await optimizeRasterUpload(fakeStrapi, file, 'webp', {
      mode: 'webp',
      webpQuality: 80,
      jpegQuality: 80,
      pngCompressionLevel: 9,
      maxWidth: 50,
      maxHeight: 40,
    });

    expect(file.mimetype).toBe('image/webp');
    expect(file.detectedMimeType).toBe('image/webp');
    expect(file.originalFilename).toBe('sample.webp');
    const meta = await sharp(file.filepath).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(50);
    expect(meta.height).toBe(40);
  });

  it('compresses JPEG in compress mode while keeping JPEG format', async () => {
    let sharpAvailable = true;
    try {
      require.resolve('sharp');
    } catch {
      sharpAvailable = false;
    }
    if (!sharpAvailable) return;

    const sharp = require('sharp');
    const jpgBuf = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 20, g: 100, b: 200 } },
    })
      .jpeg({ quality: 100 })
      .toBuffer();

    const file = files.make('photo.jpg', 'image/jpeg', jpgBuf);
    await optimizeRasterUpload(fakeStrapi, file, 'compress', {
      mode: 'compress',
      webpQuality: 82,
      jpegQuality: 60,
      pngCompressionLevel: 9,
      maxWidth: 60,
      maxHeight: 45,
    });

    expect(file.mimetype).toBe('image/jpeg');
    expect(file.originalFilename).toBe('photo.jpg');
    const meta = await sharp(file.filepath).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(60);
    expect(meta.height).toBe(45);
  });

  it('preserves aspect ratio on resize and supports single-dimension maxWidth', async () => {
    let sharpAvailable = true;
    try {
      require.resolve('sharp');
    } catch {
      sharpAvailable = false;
    }
    if (!sharpAvailable) return;

    const sharp = require('sharp');
    const pngBuf = await sharp({
      create: {
        width: 200,
        height: 100,
        channels: 4,
        background: { r: 0, g: 128, b: 255, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const file = files.make('wide.png', 'image/png', pngBuf);
    await optimizeRasterUpload(fakeStrapi, file, 'webp', {
      mode: 'webp',
      webpQuality: 80,
      jpegQuality: 80,
      pngCompressionLevel: 9,
      maxWidth: 100,
      maxHeight: 0,
    });

    const meta = await sharp(file.filepath).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(100);
    expect(meta.height).toBe(50);
  });

  it('optimizes memory-buffered uploads without filepath', async () => {
    let sharpAvailable = true;
    try {
      require.resolve('sharp');
    } catch {
      sharpAvailable = false;
    }
    if (!sharpAvailable) return;

    const sharp = require('sharp');
    const pngBuf = await sharp({
      create: { width: 80, height: 60, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const file = {
      originalFilename: 'mem.png',
      filepath: '',
      mimetype: 'image/png',
      size: pngBuf.length,
      buffer: pngBuf,
    };

    await optimizeRasterUpload(fakeStrapi, file, 'webp', {
      mode: 'webp',
      webpQuality: 80,
      jpegQuality: 80,
      pngCompressionLevel: 9,
      maxWidth: 0,
      maxHeight: 0,
    });

    expect(file.mimetype).toBe('image/webp');
    expect(file.originalFilename).toBe('mem.webp');
    expect(file.buffer).toBeInstanceOf(Buffer);
    const meta = await sharp(file.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(80);
    expect(meta.height).toBe(60);
  });

  it('preserves animation when converting animated GIF to WebP', async () => {
    let sharpAvailable = true;
    try {
      require.resolve('sharp');
    } catch {
      sharpAvailable = false;
    }
    if (!sharpAvailable) return;

    const sharp = require('sharp');
    const width = 40;
    const frameHeight = 30;
    const frames = 3;
    const frameColors = [
      { r: 255, g: 0, b: 0, alpha: 1 },
      { r: 0, g: 255, b: 0, alpha: 1 },
      { r: 0, g: 0, b: 255, alpha: 1 },
    ];
    const rawFrames = await Promise.all(
      frameColors.map((background) =>
        sharp({ create: { width, height: frameHeight, channels: 4, background } })
          .raw()
          .toBuffer()
      )
    );
    const gifBuf = await sharp(Buffer.concat(rawFrames), {
      raw: { width, height: frameHeight * frames, channels: 4, pageHeight: frameHeight },
    })
      .gif({ delay: [100, 100, 100] })
      .toBuffer();

    const skippedFile = files.make('anim-skip.gif', 'image/gif', gifBuf);
    await optimizeRasterUpload(fakeStrapi, skippedFile, 'webp', {
      mode: 'webp',
      webpQuality: 80,
      jpegQuality: 80,
      pngCompressionLevel: 9,
      maxWidth: 20,
      maxHeight: 0,
    });
    expect(skippedFile.mimetype).toBe('image/gif');
    expect(skippedFile.originalFilename).toBe('anim-skip.gif');

    const file = files.make('anim.gif', 'image/gif', gifBuf);
    await optimizeRasterUpload(
      fakeStrapi,
      file,
      'webp',
      {
        mode: 'webp',
        webpQuality: 80,
        jpegQuality: 80,
        pngCompressionLevel: 9,
        maxWidth: 20,
        maxHeight: 0,
      },
      { convertAnimatedGifs: true }
    );

    expect(file.mimetype).toBe('image/webp');
    expect(file.originalFilename).toBe('anim.webp');
    const meta = await sharp(file.filepath, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(frames);
    expect(meta.width).toBe(20);
    expect(meta.pageHeight).toBe(15);
  });
});
