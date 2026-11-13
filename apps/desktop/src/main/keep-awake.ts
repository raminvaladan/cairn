/**
 * P14b: "Keep this computer awake until the task ends" (off by default). While it is on, a task runs and the machine
 * is on mains power, main holds Electron's powerSaveBlocker (`prevent-app-suspension`: the screen may still turn off);
 * on battery it is not held, so a forgotten task never drains the battery. Released the moment the last task ends.
 */
import type { PowerState } from "@cairn/protocol";

export interface KeepAwakeDeps {
  start(): number;
  stop(id: number): void;
  onBattery(): boolean;
  /** Told whenever the state changes (main sends it to the windows). */
  publish(state: PowerState): void;
  log(message: string, fields?: Record<string, unknown>): void;
}

export class KeepAwake {
  readonly #d: KeepAwakeDeps;
  #on = false;
  #running = 0;
  #blocker: number | undefined;

  constructor(d: KeepAwakeDeps) {
    this.#d = d;
  }

  state(): PowerState {
    return { v: 1, keepAwake: this.#on, holding: this.#blocker !== undefined, onBattery: this.#d.onBattery() };
  }

  setOn(on: boolean): PowerState {
    this.#on = on;
    return this.#apply();
  }

  setRunning(n: number): PowerState {
    this.#running = n;
    return this.#apply();
  }

  /** The power source changed (powerMonitor `on-ac` / `on-battery`). */
  powerChanged(): PowerState {
    return this.#apply();
  }

  #apply(): PowerState {
    const want = this.#on && this.#running > 0 && !this.#d.onBattery();
    if (want && this.#blocker === undefined) {
      this.#blocker = this.#d.start();
      this.#d.log("keeping the computer awake until the task ends", { running: this.#running });
    } else if (!want && this.#blocker !== undefined) {
      this.#d.stop(this.#blocker);
      this.#blocker = undefined;
      this.#d.log("no longer keeping the computer awake", { on: this.#on, running: this.#running, onBattery: this.#d.onBattery() });
    }
    const s = this.state();
    this.#d.publish(s);
    return s;
  }
}
