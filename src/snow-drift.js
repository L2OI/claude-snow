/**
 * 1D Heightfield Snowdrift & Avalanche Physics:
 *  - `ComposerDrift`: Thin packable/plowable base snow layer hugging the rounded top border of the card
 *  - `SnowPile`: Multi-stage growing & diggable deep snowbank with gravity cave-ins and parabolic rounding
 *  - `SnowAccumulation`: Coordinates card-top snowdrift, bottom ground snow dunes, digging, and flying grains
 */

import {
  clamp,
  convexHullSmooth,
  edgeTaper,
  lerp,
  maxOfArray,
  smoothstep,
  softMax,
} from './math.js';
import { makeSnowCrumbSpec } from './particles.js';

const CRUMB_MASS_UNIT = 1.3;
const CRUMB_AIR_DRAG = 1.6;

/**
 * Six asymmetric Gaussian dunes defining the ground snowbank silhouette across the bottom of the page.
 */
export const GROUND_DUNE_LOBES = [
  { at: 0.04, a: 0.155, b: 0.22, c: 0.135, d: -0.2, e: 0.026, f: 0.034, g: 0.22, h: 0.95, i: 0.2, j: 0.006 },
  { at: 0.335, a: 0.062, b: 0.13, c: 0.075, d: 0.9, e: 0.016, f: 0.012, g: 0.11, h: 0.95, i: 0.1, j: 0.007 },
  { at: 0.425, a: 0.037, b: 0.06, c: 0.05, d: 0.3, e: 0.008, f: 0.008, g: 0.17, h: 0.8, i: 0.045, j: 0.005 },
  { at: 0.56, a: 0.006, b: 0.1, c: 0.1, d: 3, e: 0, f: 1, g: 0.24, h: 0.45, i: 0.08, j: 0.07 },
  { at: 0.795, a: 0.128, b: 0.115, c: 0.2, d: 0.72, e: 0.03, f: 0.027, g: 0.19, h: 1.05, i: 0.26, j: 0.005 },
  { at: 0.972, a: 0.19, b: 0.14, c: 0.16, d: 0.12, e: -0.017, f: 0.03, g: 0.13, h: 0.85, i: 0.16, j: 0.009 },
];

/**
 * Three pillowy snow mounds sitting atop the composer card.
 */
const BOX_DRIFT_MOUNDS = [
  { at: 0.13, spread: 0.27, peak: 50 },
  { at: 0.43, spread: 0.28, peak: 68 },
  { at: 0.79, spread: 0.33, peak: 82 },
];

export function boxPileTargetHeight(x, width, stageNorm) {
  const moundEnvelope = softMax(
    BOX_DRIFT_MOUNDS.map(({ at, spread, peak }) => peak * (1 - ((x / width - at) / spread) ** 2)),
    15
  );
  const rippled =
    (moundEnvelope +
      (44 + 4 * Math.sin(x / 41 + 0.4) + 4 * Math.sin(x / 97 + 2.6) - moundEnvelope) *
        0.55 *
        (1 - stageNorm)) *
    stageNorm ** 0.8;
  return rippled * edgeTaper(Math.min(x, width - 1 - x), 12 + rippled * 1.1);
}

export function groundPileProfile(x, width) {
  return (
    (1.39 *
      (0.032 +
        softMax(
          GROUND_DUNE_LOBES.map(({ at, a, b, c }) => {
            const dx = x / width - at;
            const sigma = dx < 0 ? b : c;
            return 0.85 * a * Math.exp(-((dx / sigma) ** 2));
          }),
          0.011
        ))) /
    0.23
  );
}

/**
 * Computes diagonal wind-swept dune ridge shading across the ground snowbank.
 */
export function computeGroundDuneRidgeShading(outRowShade, y, smoothedProfile, pageHeight) {
  const len = smoothedProfile.length;
  for (const lobe of GROUND_DUNE_LOBES) {
    const depthBelowCrest =
      Math.max(0, smoothedProfile[Math.floor(lobe.at * len)] - y) / pageHeight;
    const ridgeStart =
      len * (lobe.at + lobe.e * Math.sin(depthBelowCrest / lobe.f) - lobe.d * depthBelowCrest);
    const ridgeStrength = lobe.h / (1 + (depthBelowCrest / lobe.i) ** 3);
    const ridgeWidth = len * lobe.g;
    const rampWidth = len * lobe.j * (1 + depthBelowCrest * 9);
    const endIdx = Math.min(len, ridgeStart + ridgeWidth);

    for (let i = Math.max(0, Math.ceil(ridgeStart)); i < endIdx; i++) {
      const falloff = 1 - (i - ridgeStart) / ridgeWidth;
      outRowShade[i] +=
        ridgeStrength * falloff * (0.6 + 0.4 * falloff) * Math.min(1, (i - ridgeStart) / rampWidth);
    }
  }
}

/**
 * Thin interactive base snow layer hugging the top border of the composer card.
 * Supports packing, plowing into snowballs, cutting, crumb spraying, and loose-snow slumping.
 */
export class ComposerDrift {
  constructor(cardWidth, cornerRadius, initialFill) {
    this.crumbs = [];
    this.unthrownMass = 0;
    this.clusterSize = 6;
    this.seconds = 0;
    this.width = Math.max(0, Math.floor(cardWidth) - 6 + 1);

    const distFromEnds = Float64Array.from({ length: this.width }, (_, i) =>
      Math.min(i, this.width - 1 - i)
    );

    this.floor = distFromEnds.map(
      (d) => 1 - cornerRadius + Math.sqrt(cornerRadius ** 2 - Math.max(0, cornerRadius - 3 - d) ** 2)
    );
    this.fullDepth = distFromEnds.map(
      (d, i) =>
        10 *
        (0.72 + (0.16 * Math.sin(i / 31) + 0.09 * Math.sin(i / 13 + 2) + 0.03 * Math.sin(i / 5.3))) *
        edgeTaper(d, 26)
    );
    this.depth = this.fullDepth.map((h) => h * initialFill);
    this.mass = this.depth.slice();
    this.loose = new Float64Array(this.width);
  }

  fill() {
    const sum = (arr) => arr.reduce((acc, v) => acc + v, 0);
    return Math.min(1, sum(this.depth) / (sum(this.fullDepth) || 1));
  }

  has(x) {
    return x >= 0 && x < this.width;
  }

  depthAt(x) {
    const idx = Math.round(x);
    return this.has(idx) ? this.depth[idx] : 0;
  }

  packedDepth(idx) {
    return Math.min(this.depth[idx], this.mass[idx] / 3.4);
  }

  around(center, radius, fn) {
    const end = Math.min(this.width, center + radius);
    for (let i = Math.max(0, Math.ceil(center - radius)); i < end; i++) {
      fn(i);
    }
  }

  cut(idx, targetDepth, looseness = 0) {
    const removedDepth = this.depth[idx] - Math.max(0, targetDepth);
    if (removedDepth <= 0) return 0;
    const removedMass = (this.mass[idx] * removedDepth) / this.depth[idx];
    this.depth[idx] -= removedDepth;
    this.mass[idx] -= removedMass;
    this.loose[idx] = Math.max(this.loose[idx], looseness);
    return removedMass;
  }

  pack(idx, pressToDepth) {
    const compressed = Math.max(0, this.depth[idx] - Math.max(pressToDepth, this.packedDepth(idx)));
    this.depth[idx] -= compressed;
    return compressed;
  }

  add(idx, addedDepth, density) {
    this.depth[idx] += addedDepth;
    this.mass[idx] += addedDepth * density;
  }

  heap(totalMass, center, radius, density) {
    const peakHeight = (totalMass * 15) / (16 * radius * density);
    this.around(center, radius, (i) => {
      this.add(i, peakHeight * (1 - ((i - center) / radius) ** 2) ** 2, density);
    });
  }

  spray(massAmount, origin, spreadRadius, burstSpeed) {
    this.unthrownMass += massAmount * 0.14;
    while (this.unthrownMass >= this.clusterSize * CRUMB_MASS_UNIT) {
      const angle = Math.random() * 2 * Math.PI;
      const radial = Math.sqrt(Math.random());
      const dirX = Math.cos(angle) * radial;
      const dirZ = Math.sin(angle) * radial;
      const vx = origin.vx * (0.5 + Math.random() * 0.6) + dirX * burstSpeed;
      const vz = origin.vz * (0.4 + Math.random() * 0.8) + dirZ * burstSpeed;
      const spec = makeSnowCrumbSpec(Math.min(this.clusterSize, 2500 - this.crumbs.length));

      if (spec) {
        this.crumbs.push({
          ...spec,
          x: origin.x + dirX * spreadRadius,
          z: origin.z + dirZ * spreadRadius,
          vx: vx * 0.32,
          vz: vz * 0.32,
        });
      }
      this.unthrownMass -= this.clusterSize * CRUMB_MASS_UNIT;
      this.clusterSize = Math.floor(2 + Math.random() ** 2 * 13);
    }
  }

  stepCrumbs(dt, handVelocityState) {
    this.seconds += dt;
    this.crumbs = this.crumbs.filter((crumb) => {
      const prevZ = crumb.z;
      const nearHand = Math.max(
        0,
        1 - ((crumb.x - handVelocityState.x) ** 2 + (prevZ - handVelocityState.z) ** 2) / 3600
      ) / 2;
      const breeze = CRUMB_AIR_DRAG * Math.sin(this.seconds * 2.4);

      crumb.vx += (handVelocityState.vx * nearHand + breeze - crumb.vx) * CRUMB_AIR_DRAG * dt;
      crumb.vz += ((handVelocityState.vz * nearHand - crumb.vz) * CRUMB_AIR_DRAG - 780) * dt;
      crumb.x += crumb.vx * dt;
      crumb.z += crumb.vz * dt;

      const xi = Math.round(crumb.x);
      if (this.has(xi) && prevZ < this.floor[xi] - 8) {
        crumb.x = xi < this.width / 2 ? -4 : this.width + 3;
        crumb.vx *= -0.2;
      } else if (this.has(xi) && crumb.vz < 0 && crumb.z < this.floor[xi] + this.depth[xi]) {
        this.heap(CRUMB_MASS_UNIT * 0.6, clamp(xi, 11, this.width - 12), 9, 1);
        return false;
      }
      return crumb.z > -110;
    });
  }

  round(dt) {
    const { loose, depth, mass } = this;
    const first = loose.findIndex((v) => v > 0);
    if (first < 0) return false;
    const last = loose.findLastIndex((v) => v > 0);

    for (let i = first; i <= last; i++) {
      loose[i] = Math.max(0, loose[i] - dt * 4);
    }

    const iterations = Math.round(dt * 240);
    for (let step = iterations; step > 0; step--) {
      for (let i = Math.max(1, first - 1); i <= Math.min(last, this.width - 3); i++) {
        const mobility = Math.max(loose[i], loose[i + 1]);
        const hi = depth[i] > depth[i + 1] ? i : i + 1;
        const lo = 2 * i + 1 - hi;
        const transfer = (depth[hi] - depth[lo]) * 0.2 * mobility;
        if (transfer > 0.05) {
          loose[lo] = Math.max(loose[lo], mobility * 0.9);
        }
        mass[lo] += this.cut(hi, depth[hi] - transfer);
        depth[lo] += transfer;
      }
    }
    return true;
  }

  buildUp(dt) {
    const factor = 1 - Math.exp(-dt / 38);
    for (let i = 0; i < this.width; i++) {
      this.add(i, Math.max(0, this.fullDepth[i] - this.depth[i]) * factor, 1);
    }
  }
}

/**
 * Multi-stage deep snowbank (33 growth stages per column) supporting cursor digging,
 * gravity cave-in avalanches, snowball harvesting, and convex-hull rim rounding.
 */
export class SnowPile {
  constructor(width, profileFn, previousPile) {
    this.width = width;
    this.depth = new Float64Array(width);
    this.fallSpeed = new Float64Array(width);
    this.cutTo = this.depth.map(() => Infinity);

    const mapOldIndex = (i) => (i * (previousPile?.width ?? 0)) / width;
    this.stage = this.depth.map((_, i) => {
      const oldPos = mapOldIndex(i);
      const s0 = previousPile?.stage.at(oldPos) ?? 0;
      return lerp(s0, previousPile?.stage.at(oldPos + 1) ?? s0, oldPos % 1);
    });
    this.scale = this.depth.map((_, i) => previousPile?.scale.at(mapOldIndex(i)) ?? 1);

    this.depthByStage = Array.from({ length: width }, (_, x) => {
      const stages = new Float64Array(33);
      for (let s = 1; s <= 32; s++) {
        stages[s] = Math.max(stages[s - 1] + 1e-4, profileFn(x, s / 32));
      }
      return stages;
    });

    this.fullDepth = this.depth.map((_, x) => this.depthByStage[x][32]);
    this.roundDugSnow();
    this.grow(0);
  }

  peak(start = 0, end = this.width) {
    return Math.max(
      1,
      maxOfArray(this.fullDepth.subarray(Math.max(0, start), Math.max(0, end)))
    );
  }

  scaleToward(targetScaleFn, dt, growTimeConstant) {
    const shrinkRate = 1 - Math.exp(-dt / 0.04);
    const growRate = 1 - Math.exp(-dt / growTimeConstant);
    let grewNoticeably = false;

    for (let i = 0; i < this.width; i++) {
      const delta = clamp(targetScaleFn(i), 1e-4, 1) - this.scale[i];
      grewNoticeably ||= delta > this.scale[i] * 0.02;
      this.scale[i] += delta * (delta < 0 ? shrinkRate : growRate);
    }
    if (grewNoticeably) {
      this.roundDugSnow();
    }
  }

  grow(fraction) {
    for (let i = 0; i < this.width; i++) {
      const stages = this.depthByStage[i];
      this.stage[i] += (32 - this.stage[i]) * fraction;
      const idx = Math.min(31, Math.floor(this.stage[i]));
      this.depth[i] = this.scale[i] * (stages[idx] + (stages[idx + 1] - stages[idx]) * (this.stage[i] - idx));
    }
  }

  dig(leftX, rightX, cursorHeight) {
    const slice = this.depth.subarray(Math.max(0, leftX - 14), Math.max(0, rightX + 14));
    if (cursorHeight < -14 || !slice.some((h) => h > Math.max(0.5, cursorHeight - 12))) {
      return;
    }
    for (let i = 0; i < this.width; i++) {
      const horizDist = Math.max(leftX - 10 - i, i - rightX - 10, 0);
      const trenchFloor = Math.max(0, cursorHeight - 26) + 1.5 * (Math.hypot(horizDist, 9) - 9);
      if (trenchFloor < this.depth[i]) {
        this.cutTo[i] = Math.min(this.cutTo[i], trenchFloor);
      }
    }
  }

  /**
   * Protects a pedestal of snow underneath a planted snowman so digging nearby doesn't undercut it immediately.
   */
  spare(centerX, halfSpan, minHeight) {
    for (let i = 0; i < this.width; i++) {
      const distOutside = Math.max(0, Math.abs(i - centerX) - halfSpan);
      this.cutTo[i] = Math.max(this.cutTo[i], minHeight - 0.9 * distOutside);
    }
  }

  caveIn(dt, onSnowDislodged) {
    const { depth, cutTo, fallSpeed } = this;
    const first = cutTo.findIndex(Number.isFinite);
    if (first < 0) return;
    const last = cutTo.findLastIndex(Number.isFinite);

    for (let i = first; i <= last; i++) {
      const dropNeeded = depth[i] - cutTo[i];
      fallSpeed[i] += 4200 * dt;
      const stepDrop = Math.min(dropNeeded, (170 + fallSpeed[i]) * dt);
      if (stepDrop > 0) {
        onSnowDislodged(i, stepDrop, depth[i], dropNeeded * 0.7);
        depth[i] -= stepDrop;
      }
      if (stepDrop >= dropNeeded) {
        cutTo[i] = Infinity;
        fallSpeed[i] = 0;
      }
    }

    const smoothEnd = Math.min(this.width - 1, last + 50);
    for (let pass = 0; pass < 144; pass++) {
      for (let i = Math.max(1, first - 50); i < smoothEnd; i++) {
        depth[i] = Math.min(depth[i], (depth[i - 1] + depth[i + 1]) / 2 + 0.012);
      }
    }

    for (let i = 0; i < this.width; i++) {
      this.lower(i, depth[i]);
    }
  }

  take(idx, amount) {
    const taken = Math.min(amount, this.depth[idx]);
    if (taken <= 0) return 0;
    this.lower(idx, this.depth[idx] - taken);
    return taken;
  }

  add(idx, amount) {
    const headroom = this.fullDepth[idx] * this.scale[idx] - this.depth[idx];
    this.stage[idx] = 32;
    this.lower(idx, this.depth[idx] + Math.min(headroom, amount * Math.min(1, headroom / 20)));
  }

  roundDugSnow() {
    convexHullSmooth(
      this.stage,
      this.fullDepth.map((h, i) => 32 / (h * this.scale[i] * 24))
    );
  }

  lower(idx, newDepth) {
    const stages = this.depthByStage[idx];
    const unscaled = newDepth / this.scale[idx];
    let s = Math.min(31, Math.floor(this.stage[idx]));
    while (s > 0 && stages[s] > unscaled) s--;
    this.stage[idx] = s + Math.max(0, unscaled - stages[s]) / (stages[s + 1] - stages[s]);
    this.depth[idx] = newDepth;
  }
}

/**
 * Coordinates the deep snowbank atop the composer card (`onBox`), the deep snow dunes
 * along the bottom of the screen (`ground`), cursor trench digging, and flying snow grains.
 */
export class SnowAccumulation {
  constructor() {
    this.onBox = new SnowPile(0, () => 0);
    this.ground = new SnowPile(0, () => 0);
    this.grains = [];
    this.groundDepth = 0;
    this.hand = { x: 0, y: 0, vx: 0, vy: 0, at: 0 };
    this.unthrownArea = 0;
  }

  fitBox(width) {
    this.onBox = new SnowPile(width, (x, stage) => boxPileTargetHeight(x, width, stage), this.onBox);
  }

  fitGround(width, viewportMinDim) {
    const maxGroundHeight = Math.round(viewportMinDim * 0.23);
    if (width !== this.ground.width || maxGroundHeight !== this.groundDepth) {
      this.groundDepth = maxGroundHeight;
      const profile = Array.from({ length: width }, (_, x) => groundPileProfile(x, width));
      this.ground = new SnowPile(
        width,
        (x, stage) => maxGroundHeight * profile[x] * stage,
        this.ground
      );
    }
  }

  keepWithin({ aboveBox, belowContent, recents }, dt, freezeGroundGrowth) {
    const { onBox, ground } = this;
    const boxScale = (aboveBox - 20) / onBox.peak();
    onBox.scaleToward(() => boxScale, dt, 10);

    const groundScale = belowContent < 24 ? 0 : Math.min(1, (belowContent - 12) / ground.peak());
    const recLeft = (recents?.left ?? 0) * ground.width;
    const recRight = (recents?.right ?? 0) * ground.width;
    const recBelow = recents?.below ?? Infinity;
    const recScale = clamp((recBelow - 12) / ground.peak(recLeft, recRight), 0, groundScale);

    ground.scaleToward(
      (x) => recScale + (groundScale - recScale) * smoothstep(0, 220, Math.max(recLeft - x, x - recRight)),
      dt,
      freezeGroundGrowth ? Infinity : 20
    );
  }

  grow(dt, totalSnowSeconds) {
    const groundDt = clamp(totalSnowSeconds - 600, 0, dt);
    this.onBox.grow(1 - Math.exp(-dt / 360));
    this.ground.grow(1 - Math.exp(-groundDt / 1080));
  }

  dig(prevScreenX, screenPt, timeStamp, boxOrigin, canvasHeight, pushedBallX) {
    const { hand } = this;
    const elapsedMs = Math.max(4, timeStamp - hand.at);
    const smoothVel = (oldV, deltaPx) =>
      elapsedMs > 200
        ? 0
        : oldV +
          (clamp((deltaPx / elapsedMs) * 1000, -1500, 1500) - oldV) * (1 - Math.exp(-elapsedMs / 30));

    this.hand = {
      ...screenPt,
      at: timeStamp,
      vx: smoothVel(hand.vx, screenPt.x - hand.x),
      vy: smoothVel(hand.vy, screenPt.y - hand.y),
    };

    const minX = Math.min(prevScreenX, screenPt.x);
    const maxX = Math.max(prevScreenX, screenPt.x);

    this.onBox.dig(
      Math.min(minX - boxOrigin.x, pushedBallX ?? Infinity),
      Math.max(maxX - boxOrigin.x, pushedBallX ?? -Infinity),
      boxOrigin.y - screenPt.y + (pushedBallX === undefined ? 0 : 14)
    );
    this.ground.dig(minX, maxX, canvasHeight - screenPt.y);
  }

  step(dt, totalSeconds, boxOrigin, canvasHeight, isInsideBoxFn) {
    const stepDt = Math.min(dt, 1 / 30);

    this.onBox.caveIn(stepDt, (x, dropped, topZ, span) =>
      this.throwGrains(dropped, { x: boxOrigin.x + x, y: boxOrigin.y - 7 - topZ }, span)
    );
    this.ground.caveIn(stepDt, (x, dropped, topZ, span) =>
      this.throwGrains(dropped, { x, y: canvasHeight - topZ }, span)
    );

    this.grains = this.grains.filter((g) => {
      g.vx += (34 * Math.sin(g.y / 37 + totalSeconds * 1.7) - g.vx) * g.drag * stepDt;
      g.vy += ((26 * Math.sin(g.x / 43 - totalSeconds) - g.vy) * g.drag + 430) * stepDt;
      g.x += g.vx * stepDt;
      g.y += g.vy * stepDt;
      g.secondsLeft -= stepDt;
      return g.secondsLeft > 0 && !isInsideBoxFn(g.x, g.y);
    });
  }

  throwGrains(droppedHeight, origin, verticalSpan) {
    const { hand, grains } = this;
    const handSpeed = Math.hypot(hand.vx, hand.vy);

    this.unthrownArea += droppedHeight * 0.14;
    while (this.unthrownArea > 0 && grains.length < 7000) {
      const cluster = Math.floor(1 + Math.random() ** 3 * 12);
      const inherit = 0.2 + Math.random() * 0.6;
      const spawnY = origin.y + Math.random() * verticalSpan;
      const vx = hand.vx * inherit + (origin.x - hand.x) * 1.1 + (Math.random() - 0.5) * 70;
      const vy =
        Math.min(0, hand.vy) * inherit - (50 + handSpeed * 0.36) * (0.25 + Math.random() * 0.75);
      const spec = makeSnowCrumbSpec(cluster);

      if (spec) {
        grains.push({
          ...spec,
          x: origin.x,
          y: spawnY,
          vx: vx * 0.32,
          vy: vy * 0.32,
          drag: cluster < 3 ? 4 + Math.random() * 4 : 2.2 + Math.random() * 0.5,
          secondsLeft: 0.32 + Math.random() * 0.4 + Math.random() * 0.11,
        });
      }
      this.unthrownArea -= cluster * 5;
    }
    this.unthrownArea = Math.min(this.unthrownArea, 0);
  }
}
