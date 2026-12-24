export interface LineLimits {
  readonly atOnce: number;
  readonly waitMs: number;
  readonly holdMs: number;
}

export interface Place {
  readonly waitedMs: number;
  readonly open: number;
  readonly waiting: number;
  readonly refused: number;
  readonly leave: () => void;
}

export class BoundedLine {
  readonly #limits: LineLimits;
  readonly #waiting = new Set<() => void>();
  #running = 0;
  #open = 0;
  #refused = 0;

  constructor(limits: LineLimits) {
    this.#limits = limits;
  }

  enter(): Promise<Place | undefined> {
    const from = Date.now();
    if (this.#running < this.#limits.atOnce) return Promise.resolve(this.#hold(from));
    return new Promise((resolve) => {
      const admit = () => {
        clearTimeout(timer);
        resolve(this.#hold(from));
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(admit);
        this.#refused += 1;
        resolve(undefined);
      }, this.#limits.waitMs);
      this.#waiting.add(admit);
    });
  }

  #hold(from: number): Place {
    this.#running += 1;
    this.#open += 1;
    let held = true;
    let open = true;
    const release = () => {
      if (!held) return;
      held = false;
      clearTimeout(timer);
      this.#running -= 1;
      for (const admit of this.#waiting) {
        this.#waiting.delete(admit);
        admit();
        break;
      }
    };
    const timer = setTimeout(release, this.#limits.holdMs);
    const refused = this.#refused;
    this.#refused = 0;
    return {
      waitedMs: Date.now() - from,
      open: this.#open,
      waiting: this.#waiting.size,
      refused,
      leave: () => {
        if (!open) return;
        open = false;
        this.#open -= 1;
        release();
      },
    };
  }
}
