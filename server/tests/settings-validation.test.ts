import { describe, expect, it, vi } from 'vitest';
import settingsServiceFactory from '../src/services/settings';

describe('settings service validation', () => {
  function makeSettingsService(initialStoreValue: Record<string, unknown> = {}) {
    let stored: unknown = initialStoreValue;
    const store = {
      get: vi.fn<() => Promise<unknown>>(async () => stored),
      set: vi.fn<(arg: { value: unknown }) => Promise<void>>(async ({ value }) => {
        stored = value;
      }),
    };
    const strapi = {
      store: vi.fn<() => typeof store>(() => store),
      config: { get: vi.fn<() => undefined>(() => undefined) },
    } as any;
    return { service: settingsServiceFactory({ strapi }), store };
  }

  it('preserves current quality and compression levels when given null, empty string, or boolean', async () => {
    const { service } = makeSettingsService({
      webpQuality: 75,
      jpegQuality: 88,
      pngCompressionLevel: 6,
    });

    const updated = await service.set({
      webpQuality: null as any,
      jpegQuality: '' as any,
      pngCompressionLevel: false as any,
    });

    expect(updated.webpQuality).toBe(75);
    expect(updated.jpegQuality).toBe(88);
    expect(updated.pngCompressionLevel).toBe(6);
  });
});
