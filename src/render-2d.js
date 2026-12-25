/**
 * 2D Stippled Snow & Snowman Rendering:
 *  - Cached OffscreenCanvas spherical + ambient-occlusion stipple shading for snowballs
 *  - Expressive Snowman face (coal eyes, 3D-foreshortened carrot nose, waving twig arms, coral scarf)
 *  - Chaikin-smoothed overhanging snow cornice & dune sheet renderer (`SnowSheetRenderer`)
 */

import {
  clamp,
  edgeTaper,
  hash2D,
  lerp,
  periodicNoise2D,
  smoothstep,
  valueNoise1D,
} from './math.js';
import { drawSnowCrumb } from './particles.js';
import { computeGroundDuneRidgeShading } from './snow-drift.js';
import { ballRadius, stackedCenterDistance } from './snowman-physics.js';

const HEAD_POP_DELAY = 0.25;
const STIPPLE_STALE_THRESHOLD = 0.15;

const SNOWMAN_COLORS = {
  coal: '#3d3d3a',
  carrot: '#d97757',
  twig: '#3d3d3a',
};

const LEFT_EYE_POLY = [
  [-1, 0.35],
  [-0.25, 1.1],
  [0.85, 0.75],
  [1, -0.45],
  [0.1, -1.05],
  [-0.85, -0.7],
];

const RIGHT_EYE_POLY = [
  [-0.85, 0.85],
  [0.5, 1.05],
  [1.1, -0.1],
  [0.4, -1.05],
  [-0.95, -0.55],
];

const CARROT_NOSE_POLY = [
  [28.8, 3.3],
  [22.4, 3.4],
  [19.6, 3.5],
  [12.8, 4.3],
  [0.2, 4.7],
  [-3.1, 3],
  [-5, 0.6],
  [-4.7, -1.5],
  [0.4, -4.6],
  [7.2, -3.8],
  [23.2, -1.8],
  [28.6, -1],
];

const CORAL_SCARF_PARTS = [
  {
    color: '#c66146',
    rounding: 0.28,
    corners: [
      [0.14, -0.95],
      [0.66, -0.9],
      [0.93, -2.08],
      [0.33, -2.21],
    ],
  },
  {
    color: '#d97757',
    rounding: 0.47,
    corners: [
      [-0.85, -0.57],
      [0, -0.72],
      [0.86, -0.54],
      [0.9, -1],
      [0.05, -1.21],
      [-0.88, -1.04],
    ],
  },
];

const PLOP_FLIGHT_DIRS = {
  nose: 0.55,
  scarf: -0.35,
  arm: 1.35,
  eye: 0.7,
};

const snowballShadeCache = new WeakMap();

function bumpyRadiusFactor(theta) {
  return 1 + 0.025 * Math.sin(3 * theta) + 0.018 * Math.sin(5 * theta + 1);
}

function strokeSnowOutline(ctx, { edge, outline }) {
  if (edge) {
    ctx.strokeStyle = edge;
    ctx.lineJoin = 'round';
    for (const width of [13, 7]) {
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  if (outline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

function fillRoundedPolygon(ctx, vertices, rounding, transformFn) {
  const pts = vertices.map(([x, y]) => transformFn(x, y));
  ctx.beginPath();
  for (let [idx, [px, py]] of pts.entries()) {
    const midToward = (step) => {
      const [nx, ny] = pts[(idx + step + pts.length) % pts.length];
      return [px + ((nx - px) * rounding) / 2, py + ((ny - py) * rounding) / 2];
    };
    ctx.lineTo(...midToward(-1));
    ctx.quadraticCurveTo(px, py, ...midToward(1));
  }
  ctx.fill();
}

function contactSquashGeometry(upperBall, lowerBall) {
  if (!upperBall?.settled || !lowerBall) return { at: -2, a: 1 };
  const rUp = ballRadius(upperBall);
  const rLow = ballRadius(lowerBall);
  const centerDist = (rUp + rLow) * 0.87;
  const planeCos = (rLow ** 2 - centerDist ** 2 - rUp ** 2) / (2 * centerDist * rUp);
  return { at: Math.min(-0.3, planeCos), a: 1 - 0.5 * upperBall.settled };
}

function getBakedSnowballShade(ball, ballAbove, { stipple, look }) {
  const r = Math.max(1, Math.ceil(ballRadius(ball)));
  const rAbove = ballAbove ? Math.round(ballRadius(ballAbove)) : 0;
  const distAbove = ballAbove ? Math.round(stackedCenterDistance(ballAbove, ball)) : 0;
  const contact = contactSquashGeometry(ballAbove, ball);
  const cacheKey = `${r} ${rAbove} ${distAbove} ${Math.round(contact.a * 20)} ${look.body}`;

  const cached = snowballShadeCache.get(ball);
  if (cached?.key === cacheKey) return cached.canvas;

  const size = r * 4 + 16;
  const img = new ImageData(size, size);
  const pixels = new Uint32Array(img.data.buffer);

  for (let idx = 0; idx < pixels.length; idx++) {
    const lx = ((idx % size) - size / 2) / 2;
    const ly = (Math.floor(idx / size) - size / 2) / 2;

    const rimDist = Math.hypot(lx / r + 0.36, ly / r - 0.27);
    const sphereShade =
      0.22 * smoothstep(0.92, 1.14, rimDist) + 0.16 * smoothstep(1.05, 1.4, rimDist);

    let aoCarry = (ly - distAbove + 2.5 * (1 - contact.a)) / rAbove;
    aoCarry = Math.min(aoCarry, contact.at + (aoCarry - contact.at) / contact.a);
    const occDist = Math.hypot(lx - rAbove * 0.2, aoCarry * rAbove);
    const contactOcclusion = rAbove ? 0.42 * (1 - smoothstep(1.12, 1.34, occDist / rAbove)) : 0;

    pixels[idx] = stipple(lx * 2, ly * 2, 0.012 + Math.max(sphereShade, contactOcclusion));
  }

  const canvas = new OffscreenCanvas(size, size);
  canvas.getContext('2d')?.putImageData(img, 0, 0);
  snowballShadeCache.set(ball, { key: cacheKey, canvas });
  return canvas;
}

function drawSingleSnowball(ctx, assets, ball, ballAbove, ballBelow = ball.on) {
  const radius = ballRadius(ball);
  const contact = contactSquashGeometry(ball, ballBelow);
  const seamArc = [];

  ctx.beginPath();
  for (let theta = 0; theta < 2 * Math.PI; theta += 0.15) {
    const r = radius * bumpyRadiusFactor(theta + ball.angle);
    const sinT = Math.sin(theta);
    const indent = contact.at * radius - sinT * r;
    const squashLift = Math.max(0, indent) * (1 - contact.a);
    const vx = ball.x + Math.cos(theta) * r * (1 + ball.flatness * 0.35 * (1 - sinT));
    const vz = ball.z + sinT * r + squashLift - ball.flatness * 2.4 * (1 + sinT);
    ctx.lineTo(vx, vz);
    if (indent > -0.1 * radius) {
      seamArc.push({ x: vx, z: vz });
    }
  }
  ctx.closePath();
  ctx.fillStyle = assets.look.body;
  ctx.fill();

  const shadeCanvas = getBakedSnowballShade(ball, ballAbove, assets);
  const drawSpan = shadeCanvas.width / 2;

  ctx.save();
  ctx.clip();
  strokeSnowOutline(ctx, assets.look);
  ctx.globalAlpha = 0.82;
  ctx.imageSmoothingEnabled = ctx.getTransform().a !== 2;
  ctx.drawImage(shadeCanvas, ball.x - drawSpan / 2, ball.z - drawSpan / 2, drawSpan, drawSpan);

  const { ink, inkAlpha } = assets.look;
  ctx.beginPath();
  for (const pt of seamArc) {
    ctx.lineTo(pt.x, pt.z);
  }
  ctx.strokeStyle = `rgb(${ink.join(' ')} / ${(0.25 + inkAlpha) * (1 - contact.a)})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

function applyPlopAccessoryTrajectory(ctx, plop, pivot, flightDir) {
  const { middle, radius, ground, secondsLanded: t } = plop;
  const sign = Math.sign(flightDir);
  ctx.beginPath();
  ctx.rect(middle - 2000, ground + 2, 4000, 2000);
  ctx.clip();
  ctx.translate(
    pivot.x + (sign * 70 + flightDir * Math.min(radius, 22)) * t,
    pivot.z - 210 * t - 40 * t ** 2
  );
  ctx.rotate(-sign * 8 * t);
  ctx.translate(-pivot.x, -pivot.z);
}

function drawSnowmanAccessories(ctx, headBall, torsoBall, plop) {
  ctx.save();
  const preparePartTransform = (px, pz, flightDir) => {
    ctx.restore();
    ctx.save();
    if (plop) {
      applyPlopAccessoryTrajectory(ctx, plop, { x: px, z: pz }, flightDir);
    }
  };

  const age = headBall.secondsAsHead - HEAD_POP_DELAY;
  const popSpring = 1 - Math.exp(-7 * age) * Math.cos(14 * age);
  const headR = ballRadius(headBall);
  const gaze = {
    x: 0.6 + (headBall.gaze.x - 0.6) * 0.79,
    z: headBall.gaze.z * 0.79,
  };

  const faceCenterX = headBall.x + gaze.x * headR * 0.25;
  const featureScale = Math.min(headR, 6 + headR * 0.45) * popSpring;
  const eyeScale = featureScale * 0.125 * (1 - smoothstep(0, 0.12, plop?.slumped ?? 0));
  const eyeCenterZ = headBall.z + headR * (0.34 + 0.11 * gaze.z);

  // Left & Right Charcoal Eyes
  for (const side of [-1, 1]) {
    const ex = faceCenterX + side * headR * 0.32;
    preparePartTransform(ex, eyeCenterZ, side * PLOP_FLIGHT_DIRS.eye);
    ctx.fillStyle = SNOWMAN_COLORS.coal;
    fillRoundedPolygon(ctx, side < 0 ? LEFT_EYE_POLY : RIGHT_EYE_POLY, 0.7, (ux, uz) => [
      ex + ux * eyeScale,
      eyeCenterZ + uz * eyeScale,
    ]);
  }

  // 3D-Foreshortened Carrot Nose
  const noseScale = featureScale * 0.03;
  const noseZ = headBall.z + headR * (0.12 * gaze.z + 0.02);
  const noseFacing = gaze.x < 0 ? -1 : 1;
  const foreshorten = Math.max(0.14, Math.abs(gaze.x), plop?.slumped ?? 0);

  preparePartTransform(faceCenterX, noseZ, PLOP_FLIGHT_DIRS.nose);
  ctx.fillStyle = SNOWMAN_COLORS.carrot;
  fillRoundedPolygon(ctx, CARROT_NOSE_POLY, 0.7, (ux, uz) => [
    faceCenterX + noseFacing * ux * (ux > 0 ? foreshorten : 1) * noseScale,
    noseZ + (uz + ux * (0.07 + 0.16 * gaze.z)) * noseScale,
  ]);

  // Coral Scarf (unlocked on 3-tier snowmen!)
  preparePartTransform(headBall.x, headBall.z - headR, PLOP_FLIGHT_DIRS.scarf);
  ctx.globalAlpha = Math.min(1, 2 * smoothstep(0.3, 0.6, headBall.secondsAsHead));
  for (const { color, corners, rounding } of headBall.hasScarf ? CORAL_SCARF_PARTS : []) {
    ctx.fillStyle = color;
    fillRoundedPolygon(ctx, corners, rounding, (ux, uz) => [
      headBall.x + ux * headR,
      headBall.z + uz * headR,
    ]);
  }

  // Twig Arms (right arm waves hello on birth!)
  const torsoR = ballRadius(torsoBall);
  const armLen = (4.05 + torsoR * 0.37) * popSpring;
  const waveAngle =
    Math.sin(Math.min(1, age / 1.9) * Math.PI) * (0.3 + 0.27 * Math.sin(age * 15));

  for (const side of [-1, 1]) {
    const baseAngle = 0.52 + (side > 0 ? waveAngle : 0);
    const armPoint = (t, branchAngle = 0) => {
      const bend = 0.145 * (t - 0.8) + 0.038 * Math.sin(t * 9 + side);
      const theta = baseAngle + branchAngle + bend;
      return [
        torsoBall.x + side * (torsoR * 0.85 + Math.cos(theta) * armLen * t),
        torsoBall.z + torsoR * 0.24 + Math.sin(theta) * armLen * t,
      ];
    };

    preparePartTransform(...armPoint(0), side * PLOP_FLIGHT_DIRS.arm);
    ctx.beginPath();
    ctx.moveTo(...armPoint(0));
    for (let seg = 1; seg <= 12; seg++) {
      ctx.lineTo(...armPoint(seg / 12));
    }
    ctx.moveTo(...armPoint(0.65));
    ctx.lineTo(...armPoint(0.9, 0.28));
    ctx.strokeStyle = SNOWMAN_COLORS.twig;
    ctx.lineWidth = 1.75;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  ctx.restore();
}

function drawSlumpingMound(ctx, assets, plop, driftWidth) {
  const { balls, middle, radius, reach, slumped } = plop;
  const bottomZ = Math.min(...balls.map((b) => b.z - ballRadius(b)));
  const topZ = Math.max(...balls.map((b) => b.z + ballRadius(b)));
  const blend = smoothstep(0, 0.5, slumped);
  const spread = lerp(radius * 2.2, reach * 0.95, blend);
  const softClamp = (val, limit) => val / (1 + (val / limit) ** 4) ** 0.25;

  const targetFloor = lerp(
    bottomZ,
    Math.min(bottomZ, plop.topAt(middle - spread), plop.topAt(middle + spread)) - 6,
    blend
  );
  const targetPeak = lerp(topZ, plop.topAt(middle) - 3, slumped ** 0.8);

  const leftEdge = [];
  const rightEdge = [];
  for (let row = 0; row <= 80; row++) {
    const u = smoothstep(0, 80, row);
    const sampleZ = lerp(bottomZ + 0.01, topZ - 0.01, u);
    const spans = balls.flatMap((b) => {
      const sq = ballRadius(b) ** 2 - (sampleZ - b.z) ** 2;
      return sq > 0 ? [b.x - Math.sqrt(sq), b.x + Math.sqrt(sq)] : [];
    });
    if (spans.length) {
      const domeHalfW = spread * Math.sqrt(1 - u ** 0.75);
      const z = lerp(targetFloor, targetPeak, u);
      leftEdge.push({
        x: lerp(Math.min(...spans), middle - softClamp(domeHalfW, Math.max(1, middle - 4)), blend),
        z,
      });
      rightEdge.unshift({
        x: lerp(
          Math.max(...spans),
          middle + softClamp(domeHalfW, Math.max(1, driftWidth - middle - 4)),
          blend
        ),
        z,
      });
    }
  }

  ctx.beginPath();
  for (const { x, z } of [...leftEdge, ...rightEdge]) {
    ctx.lineTo(x, z);
  }
  ctx.fillStyle = assets.look.body;
  ctx.fill();
  ctx.clip();
  strokeSnowOutline(ctx, assets.look);

  const { ink, inkAlpha } = assets.look;
  const grad = ctx.createLinearGradient(middle - spread * 0.2, 0, middle + spread * 0.3, 0);
  grad.addColorStop(0, `rgb(${ink.join(' ')} / 0.02)`);
  grad.addColorStop(1, `rgb(${ink.join(' ')} / ${inkAlpha})`);
  ctx.globalAlpha = 0.7;
  ctx.fillStyle = grad;
  ctx.fill();
}

function drawPlopBody(ctx, assets, plop, driftWidth) {
  const { balls, middle } = plop;
  ctx.save();
  ctx.beginPath();
  ctx.rect(middle - 2000, 0, 4000, 4000);
  ctx.clip();
  if (plop.slumped) {
    drawSlumpingMound(ctx, assets, plop, driftWidth);
  } else {
    for (const [idx, ball] of balls.entries()) {
      drawSingleSnowball(ctx, assets, ball, balls.at(idx + 1), balls[idx - 1]);
    }
  }
  ctx.restore();
}

export function drawPlopAccessories(ctx, plops) {
  for (const plop of plops) {
    const { balls } = plop;
    const headIdx = balls.findIndex((b) => b.secondsAsHead > HEAD_POP_DELAY);
    if (headIdx > 0) {
      drawSnowmanAccessories(ctx, balls[headIdx], balls[headIdx - 1], plop);
    }
  }
}

export function drawSnowballsAndSnowmen(ctx, assets, { balls, drift }) {
  for (const plop of balls.plops) {
    drawPlopBody(ctx, assets, plop, drift.width);
  }
  for (const ball of balls.all.toSorted((a, b) => a.z - b.z)) {
    drawSingleSnowball(
      ctx,
      assets,
      ball,
      balls.all.find((upper) => upper.on === ball)
    );
  }
  for (const ball of balls.all) {
    if (ball.on && ball.secondsAsHead > HEAD_POP_DELAY) {
      drawSnowmanAccessories(ctx, ball, ball.on);
    }
  }
}

export function drawDriftCrumbs(ctx, color, { drift }) {
  ctx.fillStyle = color;
  for (const crumb of drift.crumbs) {
    const scale = 0.95 * Math.min(1, 1 + crumb.z / 110);
    drawSnowCrumb(ctx, crumb.x, crumb.z, scale, crumb);
  }
}

// ---------------------------------------------------------------------------
// Snow Sheet Renderer (Composer Card Overhanging Cornice + Bottom Ground Dunes)
// ---------------------------------------------------------------------------

function overhangAmount(height) {
  return 0.55 * smoothstep(2.5, 12, height) + 0.45 * smoothstep(10, 30, height);
}

function sampleLinear(arr, pos) {
  const last = arr.length - 1;
  if (pos <= 0 || pos >= last) return arr[pos <= 0 ? 0 : last];
  const idx = pos | 0;
  return arr[idx] + (arr[idx + 1] - arr[idx]) * (pos - idx);
}

function twoPassBoxBlur(arr, radius) {
  const blurOnce = (input) =>
    input.map((_, idx) => {
      let sum = 0;
      for (let k = idx - radius; k <= idx + radius; k++) {
        sum += input[clamp(k, 0, input.length - 1)];
      }
      return sum / (2 * radius + 1);
    });
  return blurOnce(blurOnce(arr));
}

function addMicroSnowTexture(heights, wavelength) {
  const bumps = twoPassBoxBlur(
    heights.map((_, x) => {
      const u = x / wavelength + 0.42 * valueNoise1D(x / wavelength / 1.5, 3) + 5;
      const cell = Math.floor(u);
      return (0.4 + 0.6 * hash2D(cell, 11)) * Math.sin((u - cell) * Math.PI) ** 0.8 - 0.42;
    }),
    2
  );

  return heights.map((h, x) => {
    const fine = 0.7 * valueNoise1D(x / 13, 21) + 0.3 * valueNoise1D(x / 5.5, 22);
    return (
      h +
      Math.sin(x / 19 + 1.4 * Math.sin(x / 53)) *
        smoothstep(2, 24, h) *
        (2 - 1.5 * smoothstep(40, 70, h)) +
      bumps[x] * 0.6 * Math.tanh(h / 9) +
      fine * 0.34 * smoothstep(0, 12, h)
    );
  });
}

function chaikinSubdivide(pts) {
  return pts.flatMap((p, i) => {
    const next = pts[(i + 1) % pts.length];
    const weights = Math.hypot(next.x - p.x, next.z - p.z) > 3 ? [0.25, 0.75] : [0.5];
    return weights.map((w) => ({
      x: p.x + (next.x - p.x) * w,
      z: p.z + (next.z - p.z) * w,
    }));
  });
}

function buildSnowSheetOutline(heights, boxFloor) {
  const last = heights.length - 1;
  const smoothed = twoPassBoxBlur(heights, 9);
  const hasCornice = Number(Boolean(boxFloor));
  const topCurve = [];
  const bottomCurve = [];

  for (let x = 0; x <= last; x += Math.min(x, last - x) < 24 ? 1 : 2) {
    const edgeDist = Math.min(x, last - x);
    const sideSign = x < last / 2 ? -1 : 1;
    const floorZ = boxFloor?.[x] ?? 0;
    const shoulderH = smoothed[clamp(sideSign < 0 ? 34 : last - 34, 0, last)];
    const arch = Math.sin(clamp(heights[x] / (shoulderH * 1.15 + 1), 0, 1) ** 0.62 * Math.PI);
    const bulgeX =
      sideSign *
      hasCornice *
      (1 - smoothstep(0, 90, edgeDist)) *
      (3 * smoothstep(3, 20, shoulderH) + shoulderH * 0.11 * arch);

    const sideOverhang = hasCornice * overhangAmount(shoulderH);
    const xShifted = x + sideSign * 5.5 * sideOverhang * (1 - smoothstep(0, 46, edgeDist));
    const endDrop = 9.5 * sideOverhang * edgeTaper(edgeDist, 14);
    const lipDrop =
      endDrop +
      (hasCornice *
        overhangAmount(Math.max(smoothed[x], shoulderH * (1 - smoothstep(0, 20, edgeDist)))) *
        (5.46 + 1.76 * Math.sin(x / 21 + 1.3 * Math.sin(x / 67) + 1.9) + 1.1 * Math.sin(x / 47 + 2.4)) -
        endDrop) *
        smoothstep(8, 62, edgeDist);

    topCurve.push({ x: xShifted + bulgeX * 0.26, z: floorZ + heights[x] });
    bottomCurve.push({
      x: xShifted + bulgeX * 0.06,
      z: floorZ - Math.min(1, heights[x] / 2) - lipDrop,
    });
  }

  const loop = [...topCurve, ...bottomCurve.toReversed().slice(1, -1)];
  return boxFloor ? chaikinSubdivide(chaikinSubdivide(loop)) : loop;
}

function computeSlopeShadowCrests(smoothedHeights, slopeBias) {
  const last = smoothedHeights.length - 1;
  let runLen = 0;
  let trail = 0;

  return smoothedHeights.map((_, x) => {
    const slope = (smoothedHeights[Math.max(0, x - 2)] - smoothedHeights[Math.min(last, x + 2)]) / 4;
    const facing = smoothstep(-0.02, 0.1, slope - slopeBias);
    runLen = facing > 0.5 ? runLen + 1 : runLen * 0.9;
    trail = Math.max(trail * 0.972, facing * (0.45 + 0.55 * Math.exp(-runLen / 40)));
    return trail;
  });
}

function bakeSheetStippleImage(imageData, { stipple }, heights, { boxFloor, pageHeight }) {
  const { width, height } = imageData;
  const pixels = new Uint32Array(imageData.data.buffer).fill(0);
  const last = heights.length - 1;
  const smoothed = twoPassBoxBlur(heights, 7);
  const slopeCrests = computeSlopeShadowCrests(smoothed, boxFloor ? 0 : 0.8);
  const crestEnvelope = boxFloor
    ? smoothed.map((h, x) => Math.max(h, smoothed[clamp(x, Math.min(26, last), last - 26)]))
    : smoothed;

  const ridgeDriftByDepth = Float64Array.from(
    { length: height / 2 },
    (_, d) => d * 0.7 + d * d * 0.009 - 17 * Math.sin(d / 13) * Math.exp(-d / 60)
  );
  const groundRowShade = new Float64Array(heights.length);
  const noiseRow = new Float64Array(Math.ceil(width / 2 / 23) + 1);
  const noiseCoordX = Float64Array.from({ length: width / 2 }, (_, hx) => {
    const u = hx / 23;
    return Math.floor(u) + smoothstep(0, 1, u % 1);
  });

  for (let y = -18; y < height / 2 - 30; y++) {
    if (pageHeight) {
      computeGroundDuneRidgeShading(groundRowShade.fill(0), y, smoothed, pageHeight);
    }
    const pyBase = (y + 30) * 2;
    for (let nx = 0; nx < noiseRow.length; nx++) {
      noiseRow[nx] = 0.54 * (periodicNoise2D(nx, (y + 99) / 13, 4096) - 0.5);
    }

    for (let px = 0; px < width; px += 2) {
      const col = clamp(px / 2 - 30, 0, last);
      const envH = crestEnvelope[col];
      if (y > Math.max(envH, heights[col]) + 8) continue;

      const depthFromTop = Math.max(0, envH - y);
      const warp = sampleLinear(noiseRow, noiseCoordX[px / 2]);
      const slopeShade =
        sampleLinear(slopeCrests, col + (sampleLinear(ridgeDriftByDepth, depthFromTop) + warp * 46)) /
        (1 + (depthFromTop * depthFromTop) / 4500);
      const bottomBounce =
        1 - smoothstep(-10, 4 + envH * (boxFloor ? 0.42 : 0.8), y + warp * 12);
      const totalShade =
        smoothstep(3, 26, envH) *
          (0.54 * Math.max(groundRowShade[col], slopeShade) + 0.16 * bottomBounce) +
        0.012;

      for (let py = pyBase; py < pyBase + 2; py++) {
        for (let sx = px; sx < px + 2; sx++) {
          pixels[py * width + sx] = stipple(sx, py, totalShade);
        }
      }
    }
  }
}

/**
 * Caches and renders a 2x supersampled stipple-shaded snowbank sheet onto a 2D canvas.
 */
export class SnowSheetRenderer {
  constructor() {
    this.sheet = new OffscreenCanvas(1, 1).getContext('2d');
    this.shadow = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    this.shade = new ImageData(1, 1);
    this.painted = new Float64Array();
    this.showing = false;
  }

  hasVisibleSnow(heights) {
    return heights.some((h) => h > STIPPLE_STALE_THRESHOLD);
  }

  hasChanged(heights, opts) {
    return this.hasVisibleSnow(heights) ? !this.showing || this.isStale(heights, opts) : this.showing;
  }

  draw(ctx, assets, heights, opts) {
    const { sheet } = this;
    this.showing = this.hasVisibleSnow(heights);
    if (!sheet || !this.showing) return;

    if (this.isStale(heights, opts)) {
      this.painted = heights.slice();
      this.repaint(assets, heights, opts);
    }
    ctx.imageSmoothingEnabled = ctx.getTransform().a !== 2;
    ctx.drawImage(sheet.canvas, -30, -30, sheet.canvas.width / 2, sheet.canvas.height / 2);
  }

  isStale(heights, opts) {
    const { painted } = this;
    const tol = opts.boxFloor ? STIPPLE_STALE_THRESHOLD : 0.75;
    return (
      heights.length !== painted.length ||
      heights.some((h, idx) => Math.abs(h - painted[idx]) > tol)
    );
  }

  repaint(assets, heights, opts) {
    const { sheet, shadow } = this;
    if (!sheet || !shadow) return;

    const logicalW = heights.length + 60;
    const logicalH = (Math.ceil((Math.max(...heights) + 8) / 30) + 1) * 30;

    if (this.shade.width !== logicalW * 2 || this.shade.height !== logicalH * 2) {
      this.shade = new ImageData(logicalW * 2, logicalH * 2);
      for (const { canvas } of [sheet, shadow]) {
        canvas.width = logicalW * 2;
        canvas.height = logicalH * 2;
      }
    }

    bakeSheetStippleImage(this.shade, assets, heights, opts);
    shadow.putImageData(this.shade, 0, 0);

    const outline = buildSnowSheetOutline(
      addMicroSnowTexture(heights, opts.boxFloor ? 38 : 68.4),
      opts.boxFloor
    );

    sheet.setTransform(2, 0, 0, 2, 60, 60);
    sheet.globalCompositeOperation = 'source-over';
    sheet.clearRect(-30, -30, logicalW, logicalH);
    sheet.beginPath();
    for (const { x, z } of outline) {
      sheet.lineTo(x, z);
    }
    sheet.fillStyle = assets.look.body;
    sheet.fill();

    sheet.globalCompositeOperation = 'source-atop';
    sheet.drawImage(shadow.canvas, -30, -30, logicalW, logicalH);
    strokeSnowOutline(sheet, assets.look);
  }
}
