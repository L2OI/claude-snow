/**
 * Procedural particle primitives: flying snow crumbs, organic snowflake blobs,
 * wind-blown snowdrift peak wisps, and box-edge shedding snow clumps.
 */

import { hash2D, maxOfArray, smoothstep } from './math.js';

/**
 * Generates size and shape seed for a flying snow crumb cluster.
 */
export function makeSnowCrumbSpec(clusterSize) {
  if (clusterSize < 2) return undefined;
  return {
    shape: Math.floor(Math.random() * 12),
    size: Math.sqrt(clusterSize) * 1.55 * 2 ** (0.35 * (2 * Math.random() - 1)),
  };
}

/**
 * Draws a single flying snow grain or crumb particle.
 */
export function drawSnowCrumb(ctx, x, y, scale, { shape, size }) {
  const radius = scale * size;
  if (radius < 1.5) {
    ctx.fillRect(x, y, radius, radius);
    return;
  }
  ctx.beginPath();
  for (let angle = 0; angle < 2 * Math.PI; angle += 0.3) {
    let r = 1;
    for (const harmonic of [2, 3, 5]) {
      r += (0.2 / harmonic) * Math.sin(harmonic * angle + hash2D(shape, harmonic) * 7);
    }
    r *= radius * 0.56;
    ctx.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
  }
  ctx.fill();
}

/**
 * Draws a soft 14-vertex organic flake / wisp polygon.
 * Used both to pre-bake the 12x48 snowflake sprite atlas and to draw wind wisps.
 */
export function drawFlakeBlob(ctx, x, y, radius, shapeSeed, rotation, wobble) {
  ctx.beginPath();
  for (let i = 0; i < 14; i++) {
    const theta = (i / 14) * 2 * Math.PI;
    const r =
      radius *
      (1 +
        wobble *
          (0.26 * Math.sin(2 * theta + shapeSeed * 9) +
            0.2 * Math.sin(shapeSeed * 31) * Math.sin(3 * theta + shapeSeed * 17)));
    ctx.lineTo(x + Math.cos(theta + rotation) * r, y + Math.sin(theta + rotation) * r);
  }
  ctx.fill();
}

/**
 * Subtle wind-blown wisps lifting off the tallest snowdrift peaks (when peak > 28px).
 */
export class SnowWisps {
  constructor() {
    this.all = [];
  }

  step(profileHeights, dt, elapsedSeconds) {
    const stepDt = Math.min(dt, 0.05);
    const peak = maxOfArray(profileHeights);
    const gust = peak > 28 ? smoothstep(-0.3, 1, Math.sin(elapsedSeconds * 0.9)) : 0;

    for (let budget = stepDt * 18 * gust; Math.random() < budget; budget--) {
      const x = Math.max(0, Math.floor(profileHeights.indexOf(peak) - Math.random() * 16));
      this.all.push({
        x,
        z: profileHeights[x] + 1,
        vx: 22 + Math.random() * 36,
        vz: 2 + Math.random() * 12,
        secondsLeft: 0.6 + Math.random() * 1.7,
        seed: Math.random(),
      });
    }

    this.all = this.all.filter((wisp) => {
      wisp.vz -= 13 * stepDt;
      wisp.x += wisp.vx * stepDt;
      wisp.z += wisp.vz * stepDt;
      wisp.secondsLeft -= stepDt;
      return wisp.secondsLeft > 0;
    });
  }

  draw(ctx, color, opacityScale) {
    ctx.fillStyle = color;
    for (const { x, z, secondsLeft, seed } of this.all) {
      ctx.globalAlpha = Math.min(0.9, secondsLeft) * opacityScale;
      drawFlakeBlob(
        ctx,
        x,
        z,
        0.54 * 2 ** (1.6 * seed),
        seed * 7,
        secondsLeft * (seed - 0.5) * 8.4,
        1.3
      );
    }
    ctx.globalAlpha = 1;
  }
}

const CLUMP_RADII = [1, 0.7, 0.5, 0.4];
const CLUMP_DRAG = 2.4;

/**
 * Heavy snow clumps that shake loose from the left/right corners of the composer card
 * whenever the card grows taller (e.g. typing a new line) or bounces.
 */
export class EdgeClumpShedder {
  constructor() {
    this.all = [];
  }

  shed(sideSign, profileHeights) {
    const edgeIdx = sideSign < 0 ? 14 : profileHeights.length - 1 - 14;
    const heightAtEdge = profileHeights.at(edgeIdx) ?? 0;
    if (heightAtEdge < 0.5) return;

    for (const [idx, scale] of CLUMP_RADII.entries()) {
      this.all.push({
        x: edgeIdx + sideSign * (8 - idx * 5 - Math.random() * 2),
        z: -Infinity,
        vx: sideSign * (54 - idx * 4 + Math.random() * 10),
        vz: 0,
        radius: scale * (1.8 + 1.4 * smoothstep(0, 10, heightAtEdge)),
        angle: Math.random() * 6,
        secondsLeft: 1.2 + idx * 0.1,
      });
    }
  }

  step(dt, floorHeights, snowHeights) {
    this.all = this.all.filter((clump) => {
      const xi = Math.round(clump.x);
      clump.vz -= (300 + clump.vz * CLUMP_DRAG) * dt;
      clump.x += clump.vx * dt;
      clump.z += clump.vz * dt;
      clump.angle += (clump.vx * dt) / 6;

      if (xi >= 0 && xi < snowHeights.length) {
        clump.z = Math.max(clump.z, floorHeights[xi] + snowHeights[xi] + clump.radius / 2);
      } else {
        clump.vx -= clump.vx * CLUMP_DRAG * dt;
      }

      clump.secondsLeft -= dt;
      return clump.secondsLeft > 0;
    });
  }

  draw(ctx, look) {
    ctx.fillStyle = look.clump;
    for (const { x, z, radius, angle, secondsLeft } of this.all) {
      const r = radius * smoothstep(0, 0.5, secondsLeft);
      ctx.beginPath();
      for (let theta = 0; theta < 2 * Math.PI; theta += 0.4) {
        const phase = theta + angle;
        const rad = r * (1 + 0.14 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase + 1));
        ctx.lineTo(x + Math.cos(theta) * rad, z + Math.sin(theta) * rad);
      }
      ctx.fill();
    }
  }
}
