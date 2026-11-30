// Downloads a file from our API (the session cookie goes along by itself, the
// in-memory token too where the cookie is blocked) and saves it under the name
// the server gives.

import { applyAuthHeaders } from '../services/sessionToken';

export async function downloadFromApi(path, fallbackName = 'download') {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', headers: applyAuthHeaders(new Headers()) });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
