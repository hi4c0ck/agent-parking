// src/parking/state.js — parking state factory

export function createParkingState() {
  return {
    slots: [],
    scrollX: 0,
    anims: new Map(),
    zoo: { on: true, seq: 3, spawnIn: 0, active: null },
    popup: null,
    falls: new Map(),
  };
}