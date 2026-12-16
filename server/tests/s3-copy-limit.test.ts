import { describe, expect, it } from 'vitest';
import { s3GetObjectBodyToBuffer } from '../src/services/migration';

describe('s3GetObjectBodyToBuffer', () => {
  it('rejects a declared object size over the limit before reading', async () => {
    await expect(s3GetObjectBodyToBuffer(Buffer.alloc(8), 10, 11)).rejects.toThrow(
      /maximum allowed size/i
    );
  });

  it('rejects a stream that crosses the byte limit', async () => {
    async function* stream() {
      yield Buffer.alloc(8);
      yield Buffer.alloc(8);
    }
    await expect(s3GetObjectBodyToBuffer(stream(), 10)).rejects.toThrow(/maximum allowed size/i);
  });

  it('buffers a stream within the limit', async () => {
    async function* stream() {
      yield Buffer.from('abc');
      yield Buffer.from('de');
    }
    const out = await s3GetObjectBodyToBuffer(stream(), 10);
    expect(out.toString()).toBe('abcde');
  });
});
