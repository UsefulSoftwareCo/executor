export class BoundedLine {
  readonly #limits: { readonly atOnce: number; readonly waitMs: number; readonly holdMs: number };
  readonly #waiting = new Set<() => void>();
  #running = 0;

  constructor(limits: {
    readonly atOnce: number;
    readonly waitMs: number;
    readonly holdMs: number;
  }) {
    this.#limits = limits;
  }
  enter(): Promise<(() => void) | undefined> {
    if (this.#running < this.#limits.atOnce) return Promise.resolve(this.#hold());
    return new Promise((resolve) => {
      const admit = () => {
        clearTimeout(timer);
        resolve(this.#hold());
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(admit);
        resolve(undefined);
      }, this.#limits.waitMs);
      this.#waiting.add(admit);
    });
  }

  #hold(): () => void {
    this.#running += 1;
    let held = true;
    const leave = () => {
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
    const timer = setTimeout(leave, this.#limits.holdMs);
    return leave;
  }
}
