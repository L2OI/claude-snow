/**
 * Interactive Snowball & Snowman Physics Engine:
 *  - `SnowPlowBank`: Cursor-driven snow plowing along the card lip that curls into rolling snowballs
 *  - `SnowballManager`: Rolling growth, throwing/bursting, merging, 2- & 3-tier snowman stacking,
 *    pendulum carrying, scarf activation, and cursor-tracking snowman gaze
 *  - `SnowmanTug` & `SnowmanPlop`: Tug-to-topple spring resistance and comical slumping collapse
 *  - `InteractiveSnowController`: Unified pointer & touch state machine
 */

import { clamp, edgeTaper, lerp, smoothstep } from './math.js';

const MAX_BALL_MASS = 5300;
const TUG_LIMITS = { x: 2, z: 2 };

export function ballRadius(ball) {
  return Math.sqrt(ball.mass / 1.6 / Math.PI);
}

export function stackedCenterDistance(ballA, ballB) {
  const { settled = 0 } = ballA.z > ballB.z ? ballA : ballB;
  return (ballRadius(ballA) + ballRadius(ballB)) * lerp(0.88, 0.81, settled);
}

/**
 * Returns the bottom-to-top array of stacked balls ending at `topBall`.
 */
export function getStackChain(topBall) {
  const chain = [topBall];
  for (let cur = topBall.on; cur && !chain.includes(cur); cur = cur.on) {
    chain.unshift(cur);
  }
  return chain;
}

function stackOffsetAboveBase(ball) {
  return getStackChain(ball).reduce(
    (sum, item) => sum + (item.on ? stackedCenterDistance(item, item.on) : 0),
    0
  );
}

function isRollingFast(ball) {
  return !ball.carrying && Math.abs(ball.vx) > 25;
}

/**
 * Resolves overlap between `ball` and `obstaclePt` at `minDist`, returning normal impact speed.
 */
export function resolveCircleCollision(ball, obstaclePt, minDist) {
  const dist = Math.hypot(ball.x - obstaclePt.x, ball.z - obstaclePt.z);
  if (!dist || dist >= minDist) return 0;

  const nx = (ball.x - obstaclePt.x) / dist;
  const nz = (ball.z - obstaclePt.z) / dist;
  const impactSpeed = Math.max(0, -ball.vx * nx - ball.vz * nz);

  ball.x = obstaclePt.x + nx * minDist;
  ball.z = obstaclePt.z + nz * minDist;
  ball.vx += impactSpeed * nx;
  ball.vz += impactSpeed * nz;
  return impactSpeed;
}

function placeBallAtAngle(upperBall, lowerBall, leanAngle) {
  const dist = stackedCenterDistance(upperBall, lowerBall);
  upperBall.x = lowerBall.x + Math.sin(leanAngle) * dist;
  upperBall.z = lowerBall.z + Math.cos(leanAngle) * dist;
  upperBall.vx = 0;
  upperBall.vz = 0;
}

function updateSettledCompression(dt, balls) {
  const before = balls.map(stackOffsetAboveBase);
  for (const ball of balls) {
    const settled = ball.settled ?? 0;
    ball.settled = settled + ((ball.on ?? ball.carrying ? 1 : 0) - settled) * 14 * dt;
  }
  const after = balls.map(stackOffsetAboveBase);
  for (const [idx, ball] of balls.entries()) {
    ball.z += after[idx] - before[idx];
  }
}

function updateHeadWobbleRiding(dt, balls, heldBall) {
  for (const ball of balls) {
    const { riding, on } = ball;
    if (riding && on?.mass && ball !== heldBall && riding.seconds < 1.3) {
      riding.seconds += dt;
      placeBallAtAngle(
        ball,
        on,
        riding.lean * Math.exp(-2.6 * riding.seconds) * Math.cos(12 * riding.seconds ** 2)
      );
    } else {
      ball.riding = undefined;
    }
  }
}

function stepCarriedPendulum(upperBall, lowerBall, targetLean, dt) {
  upperBall.carried ??= {
    lean: Math.atan2(upperBall.x - lowerBall.x, upperBall.z - lowerBall.z),
    spin: 0,
  };
  const { carried } = upperBall;
  const combinedTarget = targetLean + (lowerBall.carried?.lean ?? 0) * 0.55;
  carried.spin += ((combinedTarget - carried.lean) * 170 - carried.spin * 8) * dt;
  carried.lean = clamp(carried.lean + carried.spin * dt, -0.55, 0.55);
  placeBallAtAngle(upperBall, lowerBall, carried.lean);
  upperBall.vx = lowerBall.vx * 0.9;
  upperBall.vz = lowerBall.vz;
}

function updateCarryingChains(dt, balls, heldBall, extraLean = 0) {
  const childrenAbove = (parent) => balls.filter((b) => b.on === parent && b !== heldBall);

  if (heldBall && childrenAbove(heldBall).length) {
    heldBall.carrying = { held: true, secondsDown: 0 };
  }

  const visited = new Set();
  const propagateCarry = (parent, lean) => {
    for (const child of childrenAbove(parent).filter((b) => !visited.has(b))) {
      visited.add(child);
      stepCarriedPendulum(child, parent, lean, dt);
      propagateCarry(child, lean);
    }
  };

  for (const ball of balls) {
    const { carrying } = ball;
    if (!carrying) continue;

    const isHeldNow = ball === heldBall;
    const whippedTooFast = carrying.held && !isHeldNow && Math.hypot(ball.vx, ball.vz) > 1000;
    const restingDown = !isHeldNow && (Boolean(ball.on ?? ball.wedged) || ball.grounded);

    carrying.held = isHeldNow;
    carrying.secondsDown = restingDown ? carrying.secondsDown + dt : 0;
    if (restingDown) {
      ball.vx *= Math.exp(-22 * dt);
    }

    if (whippedTooFast || carrying.secondsDown > 0.7 || !childrenAbove(ball).length || ball.riding) {
      ball.carrying = undefined;
    } else {
      propagateCarry(ball, clamp(-ball.vx / 900, -0.2, 0.2) + (isHeldNow ? extraLean : 0));
    }
  }

  for (const ball of balls) {
    if (!visited.has(ball)) {
      ball.carried = undefined;
    }
  }
}

function stepBallMerge(smaller, larger, dt) {
  const transferred = smaller.mass < 30 ? smaller.mass : smaller.mass * 11 * dt;
  smaller.mass -= transferred;
  larger.mass += transferred;
  smaller.x += (larger.vx * 0.6 + (larger.x - smaller.x) * 2) * dt;
}

/**
 * Combines base `ComposerDrift`, active `SnowPlowBank`, and deep `SnowPile` heights into
 * the unified silhouette profile rendered onto the composer card top cap.
 */
export function combineBoxSnowProfile({ drift, bank }, boxPile) {
  return boxPile.depth.map((pileH, x) => {
    const baseH = Math.max(drift.depth[x], bank.depth[x]);
    const taperedCap = 7 * edgeTaper(Math.min(x, drift.width - 1 - x), 26);
    return baseH + (taperedCap - baseH) * Math.min(1, pileH / 30) + pileH;
  });
}

/**
 * Snow bank pushed ahead of the cursor when sweeping along the top edge of the card.
 */
export class SnowPlowBank {
  constructor(drift) {
    this.mass = 0;
    this.way = 1;
    this.back = 0;
    this.halfWidth = 0;
    this.height = 0;
    this.depthAhead = 0;
    this.lumpShift = 0;
    this.strain = 0;
    this.jolt = 0;
    this.squash = 0;
    this.drift = drift;
    this.depth = new Float64Array(drift.width);
  }

  clear() {
    this.depth.fill(0);
    this.mass = 0;
    this.height = 0;
    this.halfWidth = 0;
  }

  letGo() {
    if (this.mass) {
      for (const [idx, h] of this.depth.entries()) {
        this.drift.add(idx, Math.max(0, h - this.drift.depth[idx]), 1.2);
      }
      this.clear();
    }
  }

  touch(pt, stepVec, pointerSpeed) {
    const isLarge = this.mass > 40;
    if (pt.z < (isLarge ? -20 : -9) || pt.z > 38) {
      this.letGo();
      return;
    }
    if (!isLarge && -stepVec.z > Math.abs(stepVec.x) * 1.5) {
      this.dent(pt);
      return;
    }
    if ((pt.x - this.back) * this.way < -5) {
      this.letGo();
    }
    if (!this.mass) {
      this.way = stepVec.x < 0 ? -1 : 1;
      this.back = pt.x - stepVec.x;
      this.depthAhead = Math.min(8, this.drift.depthAt(pt.x + this.way * 8));
    }
    const forwardAdvance = (pt.x - this.back) * this.way;
    if (forwardAdvance > 0) {
      this.plow(pt, forwardAdvance, Math.min(1100, pointerSpeed));
    }
  }

  dent({ x, z }) {
    const { drift } = this;
    drift.around(x, 11, (i) => {
      this.strain += 2.5 * drift.pack(i, z + ((i - x) / 5.6) ** 4 - drift.floor[i]);
    });
    if (this.strain > 80) {
      this.strain = 0;
      drift.spray(7, { x, z: z + 7, vx: 0, vz: 70 }, 6, 40);
    }
  }

  plow({ x, z }, advance, speed) {
    const { drift, way, halfWidth, height } = this;
    const bladeHeight = Math.max(0, Math.min(z - 7, 30 - this.mass * 0.4));
    let scooped = 0;

    drift.around(x, 12, (i) => {
      scooped += drift.cut(i, Math.max(0.9, bladeHeight - drift.floor[i]) + (i - x) ** 2 * 0.22);
    });

    this.back = x;
    this.lumpShift += advance * 0.16;
    this.mass += scooped * Math.max(0, 1 - this.mass / 1100);
    if (!this.mass) return;

    const frontEdge = x + way * halfWidth * 1.8;
    this.depthAhead +=
      (Math.min(8, drift.depthAt(frontEdge + way * 4)) - this.depthAhead) * advance * 0.03;

    const fastSpray = this.mass * advance * 0.035 * clamp((speed - 450) / 650, 0, 1) ** 2;
    this.mass -= fastSpray;
    drift.spray(
      fastSpray,
      { x: x + way * halfWidth, z: height, vx: way * speed * 0.6, vz: 70 + speed * 0.2 },
      4,
      40
    );

    if (way > 0 ? frontEdge > drift.width : frontEdge < 0) {
      const cliffX = way > 0 ? drift.width : 0;
      const spilled = Math.min(
        this.mass,
        advance * (3 + this.mass / Math.max(8, (cliffX - x) * way))
      );
      this.mass -= spilled;
      drift.spray(
        spilled,
        { x: cliffX + way * 10, z: height * 0.35, vx: way * Math.min(150, 30 + speed / 2), vz: 0 },
        6,
        14
      );
    }

    this.strain += scooped + (advance * this.mass) / 250;
    if (this.strain > 80) {
      const intensity = 0.3 + Math.min(0.7, this.mass / 900);
      this.strain = Math.random() * 45;
      this.jolt = 1;
      drift.spray(
        5 + intensity * 12,
        { x: x + way * halfWidth * 1.4, z: height * 0.9 + 1, vx: way * (speed * 1.15 + 30), vz: 75 },
        3,
        25
      );
    }

    if (this.mass < 0.01) {
      this.clear();
    }
  }

  shape(dt) {
    this.jolt *= Math.exp(-14 * dt);
    this.squash += (this.jolt - this.squash) * (1 - Math.exp(-30 * dt));
    if (!this.mass) return false;

    const { drift, way } = this;
    const fullness = Math.min(1, this.mass / 30);
    const rootScale = Math.sqrt(this.mass * 0.2);

    this.height = (this.depthAhead * 0.75 * fullness + rootScale) * (1 - 0.1 * this.squash);
    this.halfWidth = (4 * fullness + rootScale * 1.25) * (1 + 0.08 * this.squash);

    const center = this.back + way * (2 + this.halfWidth);
    this.depth.fill(0);

    drift.around(center, this.halfWidth, (i) => {
      const bell = Math.max(0, 1 - Math.abs((i - center) / this.halfWidth) ** 2.3) ** 0.6;
      const u = (i - center) * way - this.lumpShift;
      const w1 = Math.abs(Math.sin(u / 3.7 + Math.sin(u / 7.3)));
      const w2 = Math.abs(Math.sin(u / 1.45 + 1.7 * Math.sin(u / 4.1)));
      const bump = (1.9 * w1 + 0.8 * w2 - 1.5) * Math.min(1, rootScale / 7);
      this.depth[i] =
        (this.height * bell + bump * Math.sqrt(bell)) *
        edgeTaper(Math.min(i, drift.width - 1 - i), 12);
    });

    return this.squash > 0.01;
  }
}

/**
 * Animates a toppled snowman or over-sized snowball slumping back into the snowbank
 * while tossing its coal eyes, carrot nose, scarf, and twig arms into the air.
 */
export class SnowmanPlop {
  constructor(stackBalls, drift, pile) {
    this.slumped = 0;
    this.secondsLanded = 0;
    this.fallSpeed = 0;

    const leanSpan = stackBalls[stackBalls.length - 1].x - stackBalls[0].x;
    const velocityThrow = clamp(stackBalls[0].vx, -300, 300) / 9;

    this.balls = stackBalls.map((b) => ({ ...b }));
    this.middle = clamp(stackBalls[0].x + leanSpan + velocityThrow, 44, drift.width - 44);
    this.radius = Math.max(...stackBalls.map(ballRadius));
    this.reach = this.radius * 3.2;
    this.drift = drift;
    this.pile = pile;
    this.ground = this.topAt(this.middle);
  }

  topAt(x) {
    const pileH = this.pile.depth[Math.round(x)] || 0;
    return pileH + lerp(this.drift.depthAt(x), 7, Math.min(1, pileH / 30));
  }

  step(dt) {
    const { balls } = this;
    if (!this.secondsLanded) {
      if (balls[0].z - ballRadius(balls[0]) > this.topAt(balls[0].x) + 2) {
        this.fallSpeed += 1100 * dt;
        for (const ball of balls) {
          ball.z -= this.fallSpeed * dt;
        }
        return true;
      }
      this.splash();
    }

    this.secondsLanded += dt;
    const t = this.secondsLanded;
    const slumpProgress = 1 - (1 + 7.8 * t) * Math.exp(-9 * t);
    const totalVolume = balls.reduce((sum, b, idx) => sum + ballRadius(b) * 0.85 ** idx, 0);

    this.heap(totalVolume * (slumpProgress - this.slumped));
    this.slumped = slumpProgress;
    return t < 1;
  }

  splash() {
    const { middle, radius } = this;
    for (const dir of [-1, 1]) {
      const origin = {
        x: middle + dir * radius * 1.3,
        z: this.topAt(middle) + radius * 0.8,
        vx: dir * 520,
        vz: 560,
      };
      this.drift.spray(radius * 26, origin, 8, 170);
    }
  }

  heap(deltaAmount) {
    const { drift, pile, middle, reach } = this;
    drift.around(middle, reach, (x) => {
      const profile =
        deltaAmount *
        (1 - ((x - middle) / reach) ** 2) ** 2 *
        edgeTaper(Math.min(x, drift.width - 1 - x), 40);
      const toPile = profile * smoothstep(8, 22, pile.depth[x]);
      const driftCap = 1 - smoothstep(38, 60, drift.depth[x]);
      pile.add(x, toPile);
      drift.add(x, (profile - toPile) * driftCap, 0.6);
    });
  }
}

/**
 * Elastic tug resistance when dragging the body of a planted snowman; pulling past threshold topples it.
 */
class SnowmanTug {
  constructor(stack, grabbedBall) {
    this.seconds = 0;
    this.lean = 0;
    this.atEnd = false;
    this.stack = stack;
    this.from = { x: grabbedBall.x, z: grabbedBall.z };
    this.giveX = Math.min(TUG_LIMITS.x * 0.75, ballRadius(grabbedBall) / 2);
  }

  isOver() {
    return this.atEnd || this.seconds > 0.06;
  }

  step(dt, pointer, driftWidth) {
    const { from } = this;
    this.pointerFrom ??= pointer;
    const dx = pointer.x - this.pointerFrom.x;
    const dz = pointer.z - this.pointerFrom.z;

    if (this.seconds || Math.abs(dx) > TUG_LIMITS.x || Math.abs(dz) > TUG_LIMITS.z) {
      this.seconds += dt;
    }

    const pull = Math.tanh(dx / TUG_LIMITS.x);
    const x = from.x + pull * this.giveX;
    this.lean = -pull * 0.26;
    this.atEnd = this.seconds > 0 && Math.min(x, driftWidth - x) < 70;
    return { x, z: from.z + clamp(dz, -TUG_LIMITS.z, TUG_LIMITS.z) };
  }
}

/**
 * Simulates up to 12 active snowballs and multi-tier snowmen atop the composer card.
 */
export class SnowballManager {
  constructor(drift, pile) {
    this.all = [];
    this.plops = [];
    this.ploppedInHand = false;
    this.pushWay = 1;
    this.drift = drift;
    this.pile = pile;
  }

  takeFrom(prevManager) {
    this.all = prevManager.all;
    const deltaW = this.drift.width - prevManager.drift.width;
    const oldInnerW = Math.max(1, prevManager.drift.width - 80);
    for (const ball of this.all) {
      ball.x += deltaW * clamp((ball.x - 40) / oldInnerW, 0, 1);
    }
  }

  make(initialState, mass, flatness) {
    const ball = {
      ...initialState,
      mass,
      angle: Math.random() * 6,
      flatness,
      secondsAsHead: 0,
      gaze: { x: 0, z: 0 },
    };
    if (this.all.push(ball) > 12) {
      this.burst(this.all[0], 0);
    }
    return ball;
  }

  near({ x, z }, margin) {
    return this.all.findLast((b) => Math.hypot(b.x - x, b.z - z) < ballRadius(b) + margin);
  }

  isSlumpingAt(x) {
    return this.plops.some((p) => Math.abs(p.middle - x) < p.radius * 4);
  }

  push(ball, directionSign) {
    this.pushed = ball;
    this.pushWay = directionSign;
  }

  hold(ball) {
    this.tug = this.tugOn(ball);
    this.held = ball;
    updateCarryingChains(0, this.all, ball);
  }

  isPlanted(ball) {
    return ball !== this.held && this.carries(ball);
  }

  drop() {
    this.ploppedInHand = false;
    if (this.held && this.held.mass < 20) {
      this.burst(this.held, 0);
    }
    this.held = undefined;
  }

  sinkWithPile(previousPileDepth) {
    const sinkAmounts = this.all.map((ball) => {
      const [base] = getStackChain(ball);
      const xi = Math.round(base.x);
      if (!base.grounded || !this.drift.has(xi)) return 0;
      const oldSupport = Math.min(base.z - ballRadius(base), previousPileDepth[xi]);
      return Math.max(0, oldSupport - this.pile.depth[xi]);
    });
    for (const [idx, ball] of this.all.entries()) {
      ball.z -= sinkAmounts[idx];
    }
  }

  wobbleHeads(sideSign) {
    for (const ball of this.all) {
      if (ball.secondsAsHead && !ball.carried && !ball.riding) {
        ball.riding = { lean: sideSign * 0.1, seconds: -0.36 };
      }
    }
  }

  followHand(pointer, hand, stepVec) {
    const currentPushed = this.pushed;
    if (currentPushed) {
      const r = ballRadius(currentPushed);
      const inVertBand = pointer.z > -20 && pointer.z < currentPushed.z + r + 40;
      const inHorizBand = Math.abs((currentPushed.x - pointer.x) * this.pushWay + 10) < r + 32;
      if (!this.held && currentPushed.mass && currentPushed.z > -6 && inVertBand && inHorizBand) {
        return;
      }
      this.pushed = undefined;
    }

    if (this.held || Math.abs(stepVec.x) <= Math.abs(stepVec.z) || pointer.z < -9) return;

    const dir = Math.sign(stepVec.x);
    const target = this.all.find((ball) => {
      const r = ballRadius(ball);
      const ahead = (ball.x - hand.x) * dir;
      return (
        !ball.on &&
        !this.carries(ball) &&
        ball.grounded &&
        pointer.z > ball.z - r - 20 &&
        pointer.z < ball.z + r &&
        ahead > 0 &&
        ahead < r + 3 + Math.abs(stepVec.x)
      );
    });
    this.push(target, dir);
  }

  step(dt, pointer, cardHeight) {
    const prevPositions = this.all.map(({ x, z }) => ({ x, z }));

    if (!this.held && !this.tug?.seconds) {
      this.tug = undefined;
    }
    this.tug ??= this.held && this.tugOn(this.held);

    const effectivePointer = this.tug?.step(dt, pointer, this.drift.width) ?? pointer;
    const subSteps = Math.ceil(dt * 240);
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      for (const ball of this.all) {
        if (ball.mergingInto?.mass) {
          stepBallMerge(ball, ball.mergingInto, subDt);
        } else if (ball.mass && (ball === this.held || !(ball.carried ?? ball.riding))) {
          ball.mergingInto = undefined;
          this.move(ball, subDt, effectivePointer, cardHeight);
        }
      }
    }

    this.stepPlops(dt);

    let activeMotion = this.all.some(
      (b, idx) =>
        b.flatness > 0.01 ||
        Boolean(b.mergingInto ?? b.carrying ?? b.riding) ||
        Math.hypot(b.x - prevPositions[idx].x, b.z - prevPositions[idx].z) > dt
    );

    this.all = this.all.filter(
      (b) => b.mass && (b.z > -1200 || getStackChain(b)[0] === this.held)
    );

    updateSettledCompression(dt, this.all);
    updateHeadWobbleRiding(dt, this.all, this.held);
    updateCarryingChains(dt, this.all, this.held, this.tug?.lean);

    for (const ball of this.all) {
      if (ball.grounded && this.isPlanted(ball)) {
        this.pile.spare(ball.x, ballRadius(ball) + 8, ball.z - ballRadius(ball) - 1);
      }
    }

    for (const ball of this.all) {
      const isTopOfStack = Boolean(ball.on) && !this.carries(ball);
      const baseLargeEnough = ballRadius(getStackChain(ball)[0]) >= 10.5;
      const nextHeadTime =
        isTopOfStack && (ball.secondsAsHead > 0 || baseLargeEnough)
          ? Math.min(2.2, ball.secondsAsHead + dt)
          : 0;

      activeMotion ||= nextHeadTime !== ball.secondsAsHead;
      ball.secondsAsHead = nextHeadTime;

      ball.secondsFaceless =
        (ball.wedged && Math.hypot(ball.vx, ball.vz) < 25) || (isTopOfStack && !nextHeadTime)
          ? (ball.secondsFaceless ?? 0) + dt
          : 0;

      // A 3-tier snowman (head -> torso -> base) earns Claude's coral scarf!
      ball.hasScarf = nextHeadTime > 0 && (Boolean(ball.on?.on) || ball.hasScarf);

      if (nextHeadTime && ball.on) {
        // Gently plump up a tiny head to at least 45% of its torso's mass
        ball.mass += Math.max(0, ball.on.mass * 0.45 - ball.mass) * 7 * dt;

        // Smooth 2D gaze tracking toward the user's cursor
        const eyeLevelZ = ball.z + ballRadius(ball) / 4;
        const deltaGazeX = clamp((pointer.x - ball.x) / 60, -1, 1) - ball.gaze.x;
        const deltaGazeZ = clamp((pointer.z - eyeLevelZ) / 70, -1, 1) - ball.gaze.z;
        activeMotion ||= Math.hypot(deltaGazeX, deltaGazeZ) > 0.02;
        ball.gaze.x += deltaGazeX * 9 * dt;
        ball.gaze.z += deltaGazeZ * 9 * dt;
      }
    }

    return activeMotion || this.plops.length > 0;
  }

  countNewSnowman() {
    const newStack = this.all
      .filter((b) => b.secondsAsHead > 0.5)
      .map(getStackChain)
      .find((chain) => !chain.some((b) => b.counted));
    for (const ball of newStack ?? []) {
      ball.counted = true;
    }
    return Boolean(newStack);
  }

  snowmen() {
    return this.all.filter((b) => b.on && b.secondsAsHead).map(getStackChain);
  }

  tugOn(ball) {
    const snowmanStack = this.snowmen().find((chain) => chain.slice(0, -1).includes(ball));
    return snowmanStack && new SnowmanTug(snowmanStack, ball);
  }

  stepPlops(dt) {
    if (this.tug?.isOver()) {
      this.plop(this.tug.stack);
      this.tug = undefined;
    }

    for (const ball of this.all.filter((b) => !this.carries(b))) {
      const chain = getStackChain(ball);
      const topHeavy =
        ball.on &&
        ball.on !== this.held &&
        ballRadius(ball) > ballRadius(ball.on) * 1.2 &&
        ball.on.mass > 0;
      const stuckOrTooTiny = (ball.secondsFaceless ?? 0) > 0.1;

      if (chain.length > 3 || topHeavy || stuckOrTooTiny) {
        this.plop(chain);
      }
    }

    for (const chain of this.snowmen()) {
      if (!this.drift.has(Math.round(chain[0].x))) {
        this.plop(chain);
      }
    }

    for (const ball of this.all.filter((b) => b.mass >= MAX_BALL_MASS)) {
      ball.mass = MAX_BALL_MASS;
      if (ball.grounded && !this.carries(ball)) {
        this.plop([ball]);
      }
    }

    this.plops = this.plops.filter((p) => p.step(dt));
  }

  plop(ballsToCollapse) {
    const live = ballsToCollapse.filter((b) => b.mass);
    if (live.length) {
      this.plops.push(new SnowmanPlop(live, this.drift, this.pile));
    }
    for (const ball of live) {
      ball.mass = 0;
      if (ball === this.held) {
        this.held = undefined;
        this.ploppedInHand = true;
      }
    }
  }

  carries(ball) {
    return this.all.some((other) => other.on === ball);
  }

  reachAbove(ball) {
    const rider = this.all.find((other) => other.carried && other.on === ball);
    return rider ? stackedCenterDistance(ball, rider) + this.reachAbove(rider) : ballRadius(ball);
  }

  move(ball, dt, pointer, cardHeight) {
    const { drift } = this;
    const { x: prevX, z: prevZ } = ball;
    const radius = ballRadius(ball);
    const isHeld = ball === this.held;

    ball.grounded = false;

    if (isHeld) {
      const stiffness = 1700 / (1 + ball.mass / 600);
      const damping = 1.7 * Math.sqrt(stiffness);
      ball.vx += ((pointer.x - ball.x) * stiffness - ball.vx * damping) * dt;
      ball.vz += ((pointer.z - ball.z) * stiffness - ball.vz * damping) * dt;
    } else if (ball === this.pushed) {
      const stiffness = 1500 / (1 + ball.mass / 1500);
      const pushOverlap = Math.max(0, (pointer.x - ball.x) * this.pushWay + radius + 3);
      ball.vx += (this.pushWay * pushOverlap * stiffness - ball.vx * 1.8 * Math.sqrt(stiffness)) * dt;
    } else {
      ball.vx -= ball.vx * 0.5 * dt;
    }

    ball.vz -= 1500 * dt;
    ball.x += ball.vx * dt;
    ball.z += ball.vz * dt;
    ball.flatness *= 1 - 7 * dt;

    // Newly pinched snowballs gather extra snow from the drift while held near the surface
    if (isHeld && ball.mass < 230 && Math.abs(ball.z) < 26) {
      drift.around(ball.x, 22, (i) => {
        ball.mass += drift.cut(i, drift.depth[i] - 60 * dt * (1 - ((i - ball.x) / 22) ** 2), 0.4);
      });
    }

    const xi = Math.round(ball.x);
    if (drift.has(xi) && prevZ > drift.floor[xi] - 3) {
      this.meetDrift(ball, xi, dt, { x: prevX, z: prevZ });
    } else {
      const extraTop = this.reachAbove(ball) - radius;
      const clampToCardBody = ({ x, z }) => ({
        x: clamp(x, 11, drift.width - 12),
        z: clamp(z, 14 - cardHeight - extraTop, -14),
      });
      const isInsideCardBody = (pt) =>
        clampToCardBody(pt).x === pt.x && clampToCardBody(pt).z === pt.z;

      if (isHeld && isInsideCardBody(ball) && !isInsideCardBody({ x: prevX, z: prevZ })) {
        Object.assign(ball, { x: prevX, z: prevZ, vx: 0, vz: 0 });
      }
      if (
        resolveCircleCollision(ball, clampToCardBody(ball), radius + 13) > 470 &&
        !isHeld &&
        !ball.carrying
      ) {
        this.burst(ball, 0);
      }
    }

    this.meetOthers(ball, prevX, dt);
    if (!ball.carrying) {
      ball.angle += ((ball.x - prevX) / Math.max(radius, 6)) * (ball.grounded ? 1 : 0.15);
    }
  }

  meetDrift(ball, xi, dt, prevPt) {
    const { drift } = this;
    const radius = ballRadius(ball);
    const isFree = ball !== this.held;
    const dx = Math.abs(ball.x - prevPt.x);
    const baseSurface = drift.floor[xi] + drift.packedDepth(xi) + radius - 1;
    const pileLift = Math.min(this.pile.depth[xi], Math.max(0, prevPt.z - baseSurface) + dx * 1.2);
    const supportZ = baseSurface + (ball.on ? 0 : pileLift);

    if (ball === this.pushed) {
      const snowAhead = Math.min(1, drift.depthAt(ball.x + this.pushWay * (radius + 2)) / 7);
      ball.mass += dx * (3 - 2.2 * snowAhead) * Math.max(0, 1 - ball.mass / 2500);
    }

    if (ball.z < supportZ) {
      ball.z = supportZ;
      ball.grounded = true;

      if (isRollingFast(ball)) {
        const harvestRate = ((dx * 4) / radius) * Math.max(0, 1 - ball.mass / 6000);
        drift.around(ball.x, radius, (i) => {
          ball.mass += this.pile.take(i, harvestRate * (1 - ((i - ball.x) / radius) ** 2));
        });
      }

      if (isFree && !ball.carrying && ball.vz < -470) {
        this.burst(ball, 0.45);
        return;
      }

      ball.vz = 0;
      if (isFree) {
        const floorSlope =
          drift.floor[Math.min(drift.width - 1, xi + 1)] - drift.floor[Math.max(0, xi - 1)];
        ball.vx -= clamp(ball.vx, -90 * dt, 90 * dt) + floorSlope * 400 * dt;
      }
    }

    const rolling = isRollingFast(ball);
    let scoopedFromDrift = 0;
    drift.around(ball.x, radius, (i) => {
      const bottomArc =
        ball.z - Math.sqrt(Math.max(0, radius ** 2 - (i - ball.x) ** 2)) - drift.floor[i];
      if (rolling) {
        scoopedFromDrift += drift.cut(i, Math.max(0.25, bottomArc - 1), 0.5);
      } else {
        drift.pack(i, bottomArc + 1.5);
      }
    });

    ball.vx *= ball.mass / (ball.mass + scoopedFromDrift);
    ball.mass += scoopedFromDrift;
  }

  meetOthers(ball, prevX, dt) {
    const isFree = ball !== this.held;
    const ignoreHeldSupport = ball.on && ball.on !== this.held ? this.held : undefined;
    ball.on = undefined;

    let supportedFromBelow = false;
    for (const other of this.all) {
      const dx = ball.x - other.x;
      const dz = ball.z - other.z;
      const dist = Math.hypot(dx, dz);
      const targetDist = stackedCenterDistance(ball, other);

      if (
        other === ball ||
        other === ignoreHeldSupport ||
        !ball.mass ||
        !other.mass ||
        other.carried ||
        other.carrying?.held ||
        other.mergingInto ||
        dist >= targetDist ||
        dz < -dist / 2
      ) {
        continue;
      }

      if (
        isFree &&
        other !== this.held &&
        !ball.carrying &&
        !other.carrying &&
        Math.hypot(ball.vx - other.vx, ball.vz - other.vz) > 470
      ) {
        this.burst(other, 0);
        this.burst(ball, 0);
        return;
      }

      if (!this.shove(ball, other, targetDist - dist)) {
        resolveCircleCollision(ball, other, targetDist);
        supportedFromBelow ||= isFree && dz > 0;
        if (isFree && dz > 0.6 * dist && !this.carries(other) && !other.wedged) {
          ball.x = prevX - dx * 6 * dt;
          ball.vx = 0;
          ball.vz = 0;
          ball.on = other;
        }
      }
    }

    ball.wedged = supportedFromBelow && !ball.on && !ball.grounded;
  }

  shove(ball, other, overlap) {
    const bottomDiff = ball.z - ballRadius(ball) - (other.z - ballRadius(other));
    if (
      !(Math.abs(bottomDiff) < Math.min(ballRadius(ball), ballRadius(other)) * 0.9) ||
      (!ball.grounded && !other.grounded)
    ) {
      return false;
    }

    const dir = ball.x < other.x ? -1 : 1;
    const muchBigger = ball.mass > other.mass * 3;
    const activelyDriven = ball === this.held || ball === this.pushed;
    const otherPlanted = this.isPlanted(other);

    if (otherPlanted && ball === this.pushed) {
      this.pushed = undefined;
    }

    if (
      muchBigger &&
      !ball.carrying &&
      !otherPlanted &&
      other !== this.held &&
      ball.vx * dir < (activelyDriven ? -20 : -90)
    ) {
      other.mergingInto = ball;
      other.on = undefined;
      this.drift.spray(
        14,
        { x: other.x, z: other.z + 4, vx: ball.vx * 0.6, vz: 80 },
        4,
        45
      );
      return true;
    }

    let share = other.mass > ball.mass * 3 ? 1 : other.mass / (ball.mass + other.mass);
    share = muchBigger ? 0 : share;
    share = otherPlanted === this.isPlanted(ball) ? share : Number(otherPlanted);

    const closingVel = Math.min(0, (ball.vx - other.vx) * dir);
    ball.x += dir * overlap * share;
    other.x -= dir * overlap * (1 - share);
    ball.vx -= dir * closingVel * share;
    other.vx += dir * closingVel * (1 - share);
    return true;
  }

  burst(ball, heapFraction) {
    const r = ballRadius(ball);
    if (heapFraction) {
      this.drift.heap(ball.mass * heapFraction, ball.x, r * 2.1, 1.2);
    }
    this.drift.spray(
      ball.mass * (1 - heapFraction),
      { x: ball.x, z: ball.z + 2, vx: ball.vx / 2, vz: 110 },
      r,
      170
    );
    ball.mass = 0;
  }
}

/**
 * Coordinates pointer/touch movement, snow plowing, snowball curling, and grabbing.
 */
export class InteractiveSnowController {
  constructor(drift, pile) {
    this.pointer = { x: 0, z: 1000 };
    this.lastPointer = this.pointer;
    this.hand = this.pointer;
    this.speed = 0;
    this.gathered = 0;
    this.drift = drift;
    this.pile = pile;
    this.bank = new SnowPlowBank(drift);
    this.balls = new SnowballManager(drift, pile);
  }

  point(pt, isEnterReset) {
    this.pointer = pt;
    if (isEnterReset) {
      this.bank.letGo();
      this.balls.pushed = undefined;
      this.hand = pt;
      this.lastPointer = pt;
    }
  }

  isOverBall() {
    return Boolean(this.balls.near(this.pointer, 0));
  }

  ballUnderFinger() {
    const { x, z } = this.pointer;
    const surfaceDist = (b) => Math.max(0, Math.hypot(b.x - x, b.z - z) - ballRadius(b));
    return this.balls.all
      .toSorted((a, b) => surfaceDist(a) - surfaceDist(b) || b.z - a.z)
      .find((b) => surfaceDist(b) < 14);
  }

  canGrab() {
    const { pointer, balls, drift } = this;
    const hasSnowNearby = [-20, 0, 20].some(
      (dx) => drift.depthAt(pointer.x + dx) > Math.max(1.5, pointer.z - 12)
    );
    return Boolean(balls.near(pointer, 5) ?? balls.pushed) || (pointer.z > -4 && hasSnowNearby);
  }

  grab() {
    const { pointer, balls } = this;
    this.bank.letGo();
    balls.hold(
      (balls.near(pointer, 5) && this.ballUnderFinger()) ??
        balls.pushed ??
        balls.make({ ...pointer, vx: 0, vz: 0 }, 0.01, 0)
    );
  }

  step(rawDt, cardHeight) {
    const { pointer, lastPointer, hand, drift, bank, balls } = this;
    const dt = clamp(rawDt, 0.002, 1 / 30);
    const dx = pointer.x - hand.x;
    const stepVec = {
      x:
        dx *
        (bank.mass && dx * bank.way > 0 ? 1 - Math.exp(-dt / (0.008 + bank.mass / 16000)) : 1),
      z: pointer.z - hand.z,
    };

    const instSpeed = Math.hypot(pointer.x - lastPointer.x, pointer.z - lastPointer.z) / dt;
    this.speed += (Math.min(1500, instSpeed) - this.speed) * 20 * dt;
    this.lastPointer = pointer;

    balls.followHand(pointer, hand, stepVec);

    if (balls.held ?? balls.pushed ?? (balls.ploppedInHand || balls.isSlumpingAt(pointer.x))) {
      bank.letGo();
    } else if (!balls.near(pointer, 8)) {
      const subdivs = Math.ceil(Math.hypot(stepVec.x, stepVec.z) / 2);
      for (let i = 1; i <= subdivs; i++) {
        const sub = { x: stepVec.x / subdivs, z: stepVec.z / subdivs };
        bank.touch({ x: hand.x + sub.x * i, z: hand.z + sub.z * i }, sub, this.speed);
      }
    }

    this.gather(stepVec);
    this.hand = { x: hand.x + stepVec.x, z: pointer.z };

    if (bank.mass > 300 && this.speed < 600) {
      this.curl();
    }

    const ballsActive = balls.step(dt, pointer, cardHeight);
    drift.stepCrumbs(dt, {
      ...this.hand,
      vx: clamp(stepVec.x / dt, -900, 900),
      vz: clamp(stepVec.z / dt, -900, 900),
    });

    const bankActive = bank.shape(dt);
    const driftActive = drift.round(dt);
    const pushingBank = bank.mass > 0 && Math.abs(dx) > 0.05;

    return ballsActive || bankActive || driftActive || pushingBank || drift.crumbs.length > 0;
  }

  gather(stepVec) {
    if (Math.abs(stepVec.x) < 0.05) return;
    const { pointer, drift, pile, bank, balls } = this;
    const dir = Math.sign(stepVec.x);
    const pileAt = (offset) => pile.depth[clamp(Math.round(pointer.x + dir * offset), 0, pile.width - 1)];

    const inDeepPile =
      drift.has(pointer.x) &&
      pointer.z > -10 &&
      Math.max(pileAt(12), pileAt(40)) > pointer.z - 22;
    const busyWithBall = balls.pushed ?? balls.held ?? balls.near(pointer, 30);
    const snowmanAhead = balls.all.some((b) => {
      const ahead = (b.x - pointer.x) * dir;
      return ahead > 0 && ahead < 110 && balls.isPlanted(b);
    });

    if (
      busyWithBall ||
      balls.ploppedInHand ||
      balls.isSlumpingAt(pointer.x) ||
      snowmanAhead ||
      !inDeepPile ||
      this.speed > 600 ||
      this.gathered * dir < 0
    ) {
      this.gathered = 0;
    } else if (
      Math.abs(stepVec.z) <= Math.abs(stepVec.x) * 1.5 &&
      ((this.gathered += stepVec.x), Math.abs(this.gathered) >= 44)
    ) {
      const initialMass = Math.max(bank.mass + 40, 90 + Math.min(110, pileAt(40) * 10));
      const spawnPt = {
        x: pointer.x + dir * 10,
        z: pileAt(10) + ballRadius({ mass: initialMass }) + 1,
        vx: dir * this.speed,
        vz: 0,
      };
      balls.push(balls.make(spawnPt, initialMass, 1), dir);
      bank.clear();
      this.gathered = 0;
    }
  }

  curl() {
    const { drift, bank, balls } = this;
    const offset = 2 + bank.halfWidth;
    const spawnPt = {
      x: bank.back + bank.way * offset,
      z: 7.5,
      vx: bank.way * this.speed,
      vz: 0,
    };
    balls.push(balls.make(spawnPt, bank.mass + 90, 1), bank.way);
    drift.around(bank.back + (bank.way * (offset - 6)) / 2, (offset + 6) / 2, (i) =>
      drift.cut(i, 0.9)
    );
    bank.clear();
  }
}
