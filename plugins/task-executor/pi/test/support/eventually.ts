import { setTimeout as delay } from "node:timers/promises";

// Repeats a check in real time until it passes, also while a test holds the clock of the timed scans.
export async function eventually(check: () => void): Promise<void> {
  const deadline = performance.now() + 2000;

  for (;;) {
    try {
      check();

      return;
    } catch (error) {
      if (performance.now() > deadline) throw error;
      await delay(5);
    }
  }
}
