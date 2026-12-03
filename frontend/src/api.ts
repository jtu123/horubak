let csrfToken = '';

async function getCsrfToken() {
  if (csrfToken) return csrfToken;
  const response = await fetch('/api/auth/csrf', { credentials: 'include' });
  if (!response.ok) throw new Error(`CSRF 토큰 요청 실패 (${response.status})`);
  const result = await response.json() as { csrfToken?: string };
  if (!result.csrfToken) throw new Error('CSRF 토큰을 받지 못했어요.');
  csrfToken = result.csrfToken;
  return csrfToken;
}

export async function apiFetch(
  path: string,
  options: RequestInit = {}
): Promise<Response> {

  const headers = new Headers(options.headers);
  const method = (options.method ?? 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    headers.set('X-CSRF-Token', await getCsrfToken());
  }
  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });
  if (response.status === 403) csrfToken = '';
  return response;
}
