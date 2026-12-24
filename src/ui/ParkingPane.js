// src/ui/ParkingPane.js — parking pane UI helpers

export function createParkingPaneState() {
  return {
    scrollX: 0,
    hoverBtn: null,
    popup: null,
    tip: null,
    selectedSlot: null,
  };
}

export function clampScroll(scrollX, maxScroll) {
  return Math.max(0, Math.min(scrollX, maxScroll));
}

export function hitTestButton(buttons, x, y) {
  for (const btn of buttons) {
    if (x >= btn.x && x <= btn.x + btn.w && y >= btn.y && y <= btn.y + btn.h) {
      return btn;
    }
  }
  return null;
}