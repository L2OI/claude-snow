/**
 * DOM obstacle measurement and composer card vertical bounce spring.
 * Keeps falling snowflakes and growing snowbanks cleanly clear of UI text and buttons.
 */

const DEFAULT_RECENTS_SELECTOR = '[class$="-below-cue"] button';

export function copyRelativeRect(target, rect, origin) {
  target.x = rect.x - origin.x;
  target.y = rect.y - origin.y;
  target.width = rect.width;
  target.height = rect.height;
}

export function queryVisibleRects(rootEl, selector, originRect) {
  return Array.from(rootEl.querySelectorAll(selector)).flatMap((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    if (width > 1 && height > 1 && getComputedStyle(el).visibility === 'visible') {
      return new DOMRect(x - originRect.x, y - originRect.y, width, height);
    }
    return [];
  });
}

function visibleNoticeHeight(el) {
  return el.clientHeight - (el.querySelector('[data-cds-dock-leaving]')?.clientHeight ?? 0);
}

/**
 * Measures the composer card bounding rect, extending its top edge if a notice banner is docked above it.
 */
export function measureComposerBoxRect(mainEl, cardEl) {
  const cardRect = cardEl.getBoundingClientRect();
  const bannerTops = Array.from(
    mainEl.querySelectorAll(
      '[data-chat-input-container] > [data-notices], [data-chat-input-container] > [data-notices] [data-composer-banner-layer]'
    )
  )
    .filter((el) => el.textContent && visibleNoticeHeight(el) > 1)
    .map((el) => el.getBoundingClientRect().top);

  const top = Math.min(cardRect.top, ...bannerTops);
  return new DOMRect(cardRect.x, top, cardRect.width, cardRect.bottom - top);
}

/**
 * Measures interactive UI obstacles inside `<main>` (outside the composer card itself)
 * so falling snowflakes clear around UI controls and snowdrifts scale within open headroom.
 */
export function measureObstacles(mainEl, canvasRect, boxRect, recentsSelector = DEFAULT_RECENTS_SELECTOR) {
  const selector = `:is(form, a, button, [role=button], li, p, [data-cds=Banner], [data-cds=Card], [data-snow-obstacle]):not([data-snow-card], [data-snow-card] *, [data-cds-part=composer-card] *, [data-chat-input-container] > [data-notices] *):not(${recentsSelector}, ${recentsSelector} *)`;
  const content = queryVisibleRects(mainEl, selector, canvasRect);
  const aboveElements = content.filter(
    (r) => r.y + r.height / 2 < boxRect.y && r.right > boxRect.x && r.left < boxRect.x + boxRect.width
  );
  const maxBottom = (rects) => Math.max(0, ...rects.map((r) => r.bottom));
  const isScrolling = mainEl.scrollHeight > mainEl.clientHeight + 1;

  return {
    content,
    aboveBox: boxRect.y - maxBottom(aboveElements),
    belowContent: isScrolling ? 0 : canvasRect.height - maxBottom(content),
    recents: undefined,
  };
}

export function measureObstaclesWithRecents(
  mainEl,
  canvasRect,
  boxRect,
  recentsSelector = DEFAULT_RECENTS_SELECTOR
) {
  const recentsRect = queryVisibleRects(mainEl.ownerDocument, recentsSelector, canvasRect).at(0);
  return {
    ...measureObstacles(mainEl, canvasRect, boxRect, recentsSelector),
    recents: recentsRect && {
      left: recentsRect.left / canvasRect.width,
      right: recentsRect.right / canvasRect.width,
      below: canvasRect.height - recentsRect.bottom,
    },
  };
}

const BOUNCE_INITIAL_SPEED = Math.sqrt(10800);

/**
 * Spring-damper bounce & squash controller triggered when the composer card shifts vertically
 * (for example, when multiline input expands the card).
 */
export class BoxBounceSpring {
  constructor() {
    this.height = 0;
    this.speed = 0;
    this.squashLeft = 0;
  }

  moveGround(deltaY) {
    this.height -= deltaY;
    this.speed = Math.min(this.speed, BOUNCE_INITIAL_SPEED);
  }

  isMoving() {
    return this.height !== 0 || this.squashLeft > 0;
  }

  heightScale() {
    return 1 - 0.06 * Math.sin(this.squashLeft ** 2 * Math.PI);
  }

  step(dt) {
    this.squashLeft = Math.max(0, this.squashLeft - dt / 0.26);
    const steps = Math.ceil(dt * 240);
    const subDt = dt / steps;

    for (let i = 0; i < steps && this.height !== 0; i++) {
      this.speed =
        this.height < 0 ? BOUNCE_INITIAL_SPEED - this.height / 0.04 : this.speed - 900 * subDt;
      this.height += this.speed * subDt;
      if (this.speed < 0 && this.height <= 0) {
        this.height = 0;
        this.speed = 0;
        this.squashLeft = 1;
        return true;
      }
    }
    return false;
  }
}
