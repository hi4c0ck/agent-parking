// src/integration/polling.js — polling helpers

export function createPoller(intervalMs, callback) {
  let timer = null;
  let running = false;

  return {
    start() {
      if (running) return;
      running = true;
      timer = setInterval(callback, intervalMs);
    },
    stop() {
      if (!running) return;
      running = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    isRunning() {
      return running;
    },
  };
}

export function computeBackoff(attempt, baseMs = 1000, maxMs = 30000) {
  return Math.min(baseMs * Math.pow(2, attempt), maxMs);
}