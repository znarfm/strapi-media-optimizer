import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertSafeRemoteUrl, downloadRemoteBuffer } from '../src/services/conversion';

describe('conversion remote URL safety', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    'http://localhost/file.png',
    'http://127.0.0.1/file.png',
    'http://10.0.0.1/file.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/file.png',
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

  it('rejects responses over the maximum size', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('x'.repeat(1024), { status: 200 }))
    );
    await expect(downloadRemoteBuffer('https://8.8.8.8/image.png', 100)).rejects.toThrow(
      /maximum allowed size/i
    );
  });

  it('rejects redirects to private addresses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1/secret' },
          })
      )
    );
    await expect(downloadRemoteBuffer('https://8.8.8.8/image.png', 100)).rejects.toThrow(
      /private or internal/i
    );
  });
});
