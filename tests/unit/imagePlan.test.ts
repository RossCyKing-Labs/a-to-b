import { describe, expect, it, vi } from 'vitest';
import { fitWithin, searchToTarget, SCALE_STEPS } from '~/lib/imagePlan';
import { capPixels, MAX_IMAGE_PIXELS } from '~/lib/imagePlan';

describe('fitWithin', () => {
  it('scales the long edge down to the limit, keeping aspect ratio', () => {
    expect(fitWithin(4032, 3024, 1920)).toEqual({ width: 1920, height: 1440 });
    expect(fitWithin(3024, 4032, 1920)).toEqual({ width: 1440, height: 1920 });
  });
  it('never upscales', () => {
    expect(fitWithin(800, 600, 1920)).toEqual({ width: 800, height: 600 });
  });
  it('leaves size alone when there is no limit', () => {
    expect(fitWithin(4032, 3024, undefined)).toEqual({ width: 4032, height: 3024 });
  });
});

/** Fake encoder: bytes ∝ pixel area × quality. */
const fakeEncode = (w: number, h: number) =>
  vi.fn(async (scale: number, q: number) => Math.round(w * scale * h * scale * q * 0.01));

describe('searchToTarget', () => {
  it('keeps full size and finds the highest quality that fits', async () => {
    const enc = fakeEncode(1000, 1000); // 10 000 bytes per quality point at scale 1
    const r = await searchToTarget(enc, 600_000);
    expect(r.met).toBe(true);
    expect(r.scale).toBe(1);
    expect(r.quality).toBe(60);
    expect(r.size).toBeLessThanOrEqual(600_000);
  });

  it('prefers shrinking dimensions over dropping quality below the floor', async () => {
    const enc = fakeEncode(1000, 1000);
    // At scale 1 even q40 is 400 000; target forces a smaller scale.
    const r = await searchToTarget(enc, 200_000);
    expect(r.met).toBe(true);
    expect(r.scale).toBeLessThan(1);
    expect(r.quality).toBeGreaterThanOrEqual(40);
  });

  it('uses a bounded number of encodes', async () => {
    const enc = fakeEncode(4000, 3000);
    await searchToTarget(enc, 50_000);
    expect(enc.mock.calls.length).toBeLessThanOrEqual(SCALE_STEPS.length * 8);
  });

  it('returns the smallest attempt and met=false when nothing fits', async () => {
    const enc = fakeEncode(1000, 1000);
    const r = await searchToTarget(enc, 10);
    expect(r.met).toBe(false);
    expect(r.scale).toBe(SCALE_STEPS[SCALE_STEPS.length - 1]);
  });
});

describe('capPixels', () => {
  it('shrinks a 48 MP iPhone photo under the Safari canvas limit, keeping its shape', () => {
    const { width, height } = capPixels(8064, 6048);
    expect(width * height).toBeLessThanOrEqual(MAX_IMAGE_PIXELS);
    expect(width * height).toBeGreaterThan(MAX_IMAGE_PIXELS * 0.98);
    expect(width / height).toBeCloseTo(8064 / 6048, 2);
  });
  it('leaves ordinary photos alone', () => {
    expect(capPixels(4032, 3024)).toEqual({ width: 4032, height: 3024 });
  });
});
