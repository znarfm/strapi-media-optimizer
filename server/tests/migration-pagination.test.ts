import { describe, expect, it, vi } from 'vitest';
import localMigrationControllerFactory from '../src/controllers/local-migration';
import migrationServiceFactory from '../src/services/migration';

describe('local migration pagination', () => {
  it('handles undefined body, truncates float cursor/batchSize, and rejects non-zero legacy offset', async () => {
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

    const credUrlCtx: any = {
      request: {
        body: {
          cursor: 0,
          region: 'us-east-1',
          bucket: 'my-bucket',
          accessKeyId: 'AKIA',
          secretAccessKey: 'SECRET',
          baseUrl: 'https://user:pass@cdn.example.com',
        },
      },
    };
    await ctrl.migrateBatch(credUrlCtx);
    expect(credUrlCtx.status).toBe(400);
  });
});

describe('migration security guards', () => {
  it('rejects unsafe URL schemes and only replaces leading prefix', async () => {
    const update = vi.fn<() => Promise<unknown>>(async () => ({}));
    const findPage = vi.fn<() => Promise<{ results: unknown[] }>>(async () => ({
      results: [
        {
          id: 1,
          url: '/uploads/old/img.png',
          formats: {
            thumbnail: { url: 'https://other.example/uploads/old/img.png' },
          },
        },
      ],
    }));
    const strapi = { db: { query: () => ({ findPage, update }) } } as any;
    const service = migrationServiceFactory({ strapi });

    await expect(service.applyUrlReplace('/uploads/', 'javascript:alert(1)//')).rejects.toThrow(
      /https:\/\/, http:\/\/, or a single \//i
    );
    await expect(service.applyUrlReplace('/uploads/', '//evil.example/')).rejects.toThrow(
      /https:\/\/, http:\/\/, or a single \//i
    );
    await expect(
      service.applyUrlReplace('/uploads/', 'https://user:pass@cdn.example/')
    ).rejects.toThrow(/credentials/i);

    const res = await service.applyUrlReplace('/uploads/', 'https://cdn.example/uploads/');
    expect(res.updated).toBe(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: {
        url: 'https://cdn.example/uploads/old/img.png',
        formats: {
          thumbnail: { url: 'https://other.example/uploads/old/img.png' },
        },
      },
    });
  });

  it('requires confirmEmptyPrefix: true for whole-bucket S3 delete', async () => {
    const service = migrationServiceFactory({ strapi: {} as any });
    await expect(
      service.deleteS3BatchByPrefix({
        region: 'us-east-1',
        bucket: 'my-bucket',
        prefix: '   ',
        accessKeyId: 'AKIA',
        secretAccessKey: 'SECRET',
      })
    ).rejects.toThrow(/confirmEmptyPrefix/i);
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
