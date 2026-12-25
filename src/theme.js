/**
 * Dark & Light snow theme palettes and incremental OffscreenCanvas asset baker
 * (48x12 pre-rotated snowflake sprite sheet + 256x256 tileable stipple shading LUT).
 */

import { clamp, periodicNoise2D, smoothstep } from './math.js';
import { drawFlakeBlob } from './particles.js';

function getBasePalette(mode) {
  if (mode === 'dark') {
    return {
      flake: '#ffffff',
      farAlpha: 0.4,
      nearAlpha: 0.67,
      spray: '#e9e9e8',
      wisp: '#e9e9e8',
      clump: '#e7e7e7',
      body: '#e9e9e8',
      ink: [139, 140, 142],
      inkAlpha: 0.11,
    };
  }
  return {
    flake: '#afbfd2',
    farAlpha: 1,
    nearAlpha: 1,
    spray: '#eff3f7',
    wisp: '#eff3f7',
    clump: '#dde4ee',
    body: '#f9fbfc',
    edge: 'rgb(179 196 218 / 0.015)',
    ink: [179, 196, 218],
    inkAlpha: 0.2,
  };
}

export function getSnowThemePalette(mode) {
  if (mode === 'dark') {
    return getBasePalette(mode);
  }
  return {
    ...getBasePalette(mode),
    flake: '#aac5e6',
    flakeScale: { size: 1.26, speed: 1.66, amount: 2.2 },
    spray: '#ddeaf9',
    wisp: '#ddeaf9',
    clump: '#d8e5f7',
    body: '#ffffff',
    outline: 'rgb(135 176 229 / 0.05)',
    ink: [170, 201, 240],
    inkAlpha: 0.3,
    shadeSpread: 2.37,
    grain: 0.55,
  };
}

function sampleStippleThreshold(x, y) {
  const freq = 158 / 256;
  return smoothstep(0.12, 0.88, periodicNoise2D(x * freq, y * freq, 158));
}

/**
 * Generator that incrementally bakes:
 *  1. `stampFlake`: 12 organic snowflake shapes x 48 rotation steps on an OffscreenCanvas atlas
 *  2. `stipple(x, y, shade)`: 32-bit RGBA stipple dither lookup table for editorial snow shading
 *
 * Yields across frames so startup never drops a frame.
 */
export function* createThemeAssetBaker(look) {
  const scale = look.flakeScale?.size ?? 1;
  const cellPx = Math.ceil(10 * scale);
  const baseRadius = 2.4 * scale;
  const atlasCtx = new OffscreenCanvas(48 * cellPx, 12 * cellPx).getContext('2d');
  if (!atlasCtx) return;

  atlasCtx.fillStyle = look.flake;
  for (let shapeIdx = 0; shapeIdx < 12; shapeIdx++) {
    for (let rotIdx = 0; rotIdx < 48; rotIdx++) {
      drawFlakeBlob(
        atlasCtx,
        (rotIdx + 0.5) * cellPx,
        (shapeIdx + 0.5) * cellPx,
        baseRadius,
        shapeIdx,
        (rotIdx / 48) * 2 * Math.PI,
        1
      );
    }
    if ((shapeIdx + 1) % 3 === 0) yield;
  }

  const stampFlake = (targetRenderer, x, y, radius, shapeNorm, angleRadians) => {
    const turns = angleRadians / (2 * Math.PI);
    const drawSize = (cellPx * radius) / baseRadius;
    const srcX = Math.floor((turns - Math.floor(turns)) * 48) * cellPx;
    const srcY = Math.floor(shapeNorm * 12) * cellPx;
    targetRenderer.drawImage(
      atlasCtx.canvas,
      srcX,
      srcY,
      cellPx,
      cellPx,
      x - drawSize / 2,
      y - drawSize / 2,
      drawSize,
      drawSize
    );
  };

  const { shadeSpread = 3, grain = 1 } = look;
  const computeStippleAlpha = (shade, threshold) => {
    const boosted = Math.min(1, shade * shadeSpread);
    const dithered = clamp((boosted - threshold) * 5 + 0.2, 0, 1);
    return grain * dithered + (1 - grain) * boosted;
  };

  // 256x256 tileable noise threshold map (values 0..127)
  const noiseMap = new Uint8Array(65536);
  for (let idx = 0; idx < noiseMap.length; idx++) {
    noiseMap[idx] = sampleStippleThreshold(idx % 256, Math.floor(idx / 256)) * 127;
    if (idx % 8192 === 0) yield;
  }

  // 128 shade levels x 128 threshold levels RGBA32 LUT
  const lutBytes = new Uint8ClampedArray(65536);
  for (let idx = 0; idx < 16384; idx++) {
    lutBytes.set(look.ink, idx * 4);
    lutBytes[idx * 4 + 3] =
      255 * look.inkAlpha * computeStippleAlpha(Math.floor(idx / 128) / 128, (idx % 128) / 128);
  }
  const lutPixels = new Uint32Array(lutBytes.buffer);

  return {
    look,
    stampFlake,
    stipple: (x, y, shade) =>
      lutPixels[
        Math.min(127, Math.floor(shade * 128)) * 128 + noiseMap[(y & 255) * 256 + (x & 255)]
      ],
  };
}
