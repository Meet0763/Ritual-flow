export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request(url, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}

export const api = {
  me: () => request('/api/auth/me'),
  login: (username, password) =>
    request('/api/auth/login', { method: 'POST', body: { username, password } }),
  register: ({ username, password, displayName, avatar }) =>
    request('/api/auth/register', {
      method: 'POST',
      body: { username, password, displayName, avatar }
    }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),

  getState: () => request('/api/state'),
  saveState: (state, expectedVersion) =>
    request('/api/state', { method: 'PUT', body: { state, expectedVersion } }),

  listBackups: () => request('/api/backups'),
  createBackup: (label) =>
    request('/api/backups', { method: 'POST', body: { label } }),
  restoreBackup: (id) =>
    request(`/api/backups/${id}/restore`, { method: 'POST' }),

  getIcalStatus: () => request('/api/ical/status'),
  rotateIcalToken: () => request('/api/ical/token', { method: 'POST' }),
  revokeIcalToken: () => request('/api/ical/token', { method: 'DELETE' })
};
