// src/shared/palette.js — drive palette

export const DRIVE_GOLD = {
  accent: '#D4AF37',
  deep: '#D4AF37',
  ink: '#0F172A',
  slate: '#0F172A',
  cream: '#F8F1E1',
  pale: '#F8F1E1',
  dark: '#070A12',
};

export function mixHex(a, b, t) {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round(((pa >> 16) & 0xff) * (1 - t) + ((pb >> 16) & 0xff) * t);
  const g = Math.round(((pa >> 8) & 0xff) * (1 - t) + ((pb >> 8) & 0xff) * t);
  const bl = Math.round((pa & 0xff) * (1 - t) + (pb & 0xff) * t);
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
}

export function hexShade(hex, f) {
  const p = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.round(((p >> 16) & 0xff) * f));
  const g = Math.min(255, Math.round(((p >> 8) & 0xff) * f));
  const b = Math.min(255, Math.round((p & 0xff) * f));
  return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
}

export function drivePaletteFor(mode, profileId, paintForFn) {
  if (mode === 'gold') return { ...DRIVE_GOLD };
  const base = (paintForFn && paintForFn(profileId || 'default')) || '#D4AF37';
  const ink = mixHex('#05070c', base, 0.3);
  return {
    accent: hexShade(base, 1.18),
    deep: hexShade(base, 1.18),
    ink,
    slate: ink,
    cream: mixHex(base, '#ffffff', 0.92),
    pale: mixHex(base, '#ffffff', 0.92),
    dark: mixHex('#030406', base, 0.16),
  };
}