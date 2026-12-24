// src/parking/layout.js — parking slot layout helpers

export function seedSlots() {
  const t = Math.floor(Date.now() / 1000);
  const mk = (id, state, autoStart, idleSec) => ({
    id, state, autoStart, lastActive: t - idleSec, memMB: 0,
  });
  return [
    mk('engine-workspace', 'parked', false, 3600),
    mk('default', 'served', true, 0),
    mk('nmark', 'parked', false, 7200),
  ];
}

export function slotX(slotIndex, slotWidth = 120) {
  return slotIndex * slotWidth;
}