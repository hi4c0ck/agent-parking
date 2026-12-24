// src/integration/toggle-queue.js — FIFO toggle queue

export function createToggleQueue() {
  const queue = [];

  return {
    enqueue(item) {
      queue.push(item);
    },
    dequeue() {
      return queue.shift() || null;
    },
    peek() {
      return queue[0] || null;
    },
    size() {
      return queue.length;
    },
    clear() {
      queue.length = 0;
    },
    isEmpty() {
      return queue.length === 0;
    },
  };
}