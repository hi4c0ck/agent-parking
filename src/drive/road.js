// src/drive/road.js — road geometry functions

export const roadYAt = (z) =>
  2.1 * Math.sin(z * 0.021) +
  1.05 * Math.sin(z * 0.047 + 1.7) +
  0.45 * Math.sin(z * 0.11 + 0.6);

export const roadXAt = (z) =>
  5.0 * Math.sin(z * 0.0085 + 0.4) +
  2.2 * Math.sin(z * 0.021 + 2.1);

export const gradeAt = (z) =>
  Math.atan2(
    roadYAt(z + 2.6) - roadYAt(z - 2.6),
    5.2
  );