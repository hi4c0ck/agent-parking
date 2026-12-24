// src/integration/backend-client.js — backend API client helpers

export function buildStatusUrl(baseUrl, profileId) {
  return `${baseUrl}/status?profile=${encodeURIComponent(profileId)}`;
}

export function buildParkUrl(baseUrl, profileId) {
  return `${baseUrl}/park?profile=${encodeURIComponent(profileId)}`;
}

export function buildUnparkUrl(baseUrl, profileId) {
  return `${baseUrl}/unpark?profile=${encodeURIComponent(profileId)}`;
}

export function parseStatusResponse(data) {
  if (!data || typeof data !== 'object') return null;
  return {
    rssMB: data.rssMB || 0,
    privateMB: data.privateMB || 0,
    profiles: data.profiles || {},
    fleet: data.fleet || {},
  };
}