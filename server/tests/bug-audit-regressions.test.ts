import { describe, expect, it, vi } from 'vitest';
import settingsServiceFactory from '../src/services/settings';
import conversionControllerFactory from '../src/controllers/conversion';
import localMigrationControllerFactory from '../src/controllers/local-migration';
import migrationServiceFactory from '../src/services/migration';

describe('bug audit regressions', () => {
  describe('settings service clamping', () => {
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

    it('preserves current webpQuality/jpegQuality/pngCompressionLevel when given null, empty string, or boolean', async () => {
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

  describe('controller body guards and numeric normalization', () => {
    it('conversion.convertBatch handles undefined request body and rounds float quality', async () => {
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
    });

    it('localMigration.migrateBatch handles undefined body and truncates float cursor/batchSize', async () => {
      const migrateBatch = vi.fn<
        (cursor: number, batchSize: number, cfg: unknown) => Promise<Record<string, unknown>>
      >(async () => ({
        results: [],
        processed: 0,
        succeeded: 0,
        failed: 0,
        remaining: 0,
        nextCursor: 0,
        done: true,
      }));
      const strapi = {
        plugin: () => ({
          service: () => ({ migrateBatch }),
        }),
      } as any;
      const ctrl = localMigrationControllerFactory({ strapi });

      const emptyCtx: any = { request: {} };
      await ctrl.migrateBatch(emptyCtx);
      expect(emptyCtx.status).toBe(400);

      const floatCtx: any = {
        request: {
          body: {
            cursor: 12.9,
            batchSize: 4.8,
            region: 'us-east-1',
            bucket: 'my-bucket',
            accessKeyId: 'AKIA',
            secretAccessKey: 'SECRET',
            baseUrl: 'https://cdn.example.com',
          },
        },
      };
      await ctrl.migrateBatch(floatCtx);
      expect(migrateBatch).toHaveBeenCalledWith(12, 4, expect.any(Object));

      const legacyOffsetCtx: any = {
        request: {
          body: {
            offset: 5,
            batchSize: 5,
            region: 'us-east-1',
            bucket: 'my-bucket',
            accessKeyId: 'AKIA',
            secretAccessKey: 'SECRET',
            baseUrl: 'https://cdn.example.com',
          },
        },
      };
      await ctrl.migrateBatch(legacyOffsetCtx);
      expect(legacyOffsetCtx.status).toBe(400);
    });
  });

  describe('migration preview ordering', () => {
    it('passes orderBy: { id: asc } in previewUrlReplace', async () => {
      const findPage = vi.fn<(q: unknown) => Promise<{ results: unknown[] }>>(async () => ({
        results: [],
      }));
      const strapi = {
        db: { query: () => ({ findPage }) },
      } as any;
      const service = migrationServiceFactory({ strapi });
      await service.previewUrlReplace('https://old.example.com', 'https://new.example.com');
      expect(findPage).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { id: 'asc' },
        })
      );
    });
  });
});
