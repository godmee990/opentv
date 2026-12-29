import type { DirectorDetail, DirectorMessage, DirectorSession, DirectorShot } from '@shared/v2/director-studio';
import type { Expansion, LoraRun } from '@shared/v2/lab';
import { apiUrl } from './transport';
import { apiRequest } from './client';

const sessions = '/v2/director-studio/sessions';
const shots = '/v2/director-studio/shots/';
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });
const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });

const sequence = '/v2/director/sessions/';
export const director = {
  mode: (id: string, mode: DirectorSession['mode'], storyBible: DirectorSession['storyBible']) =>
    apiRequest<DirectorDetail>(sequence + id + '/story-bible', put({ mode, storyBible })),
  action: (id: string, path: string, body: unknown = {}) =>
    apiRequest<DirectorDetail & { traceId?: string }>(sequence + id + '/' + path, post(body)),
  quality: (id: string, qualityPreset: DirectorShot['qualityPreset']) =>
    apiRequest<DirectorDetail>(sequence + id + '/shots/quality', put({ qualityPreset })),
  deleteShot: (id: string, shotId: string) =>
    apiRequest<DirectorDetail>(sequence + id + '/shots/' + shotId, { method: 'DELETE' }),
  frame: (path: string) => apiUrl('/v2/director/continuity-frames/' + path.split('/').at(-1)),
  video: (id: string) => apiUrl(sequence + id + '/video'),
  list: () => apiRequest<DirectorSession[]>(sessions),
  create: (title: string) => apiRequest<DirectorDetail>(sessions, post({ title })),
  get: (id: string) => apiRequest<DirectorDetail>(sessions + '/' + id),
  update: (s: DirectorSession) => apiRequest<DirectorSession>(sessions + '/' + s.sessionId, put(s)),
  remove: (id: string) => apiRequest(sessions + '/' + id, { method: 'DELETE' }),
  chat: (id: string, message: string, pinnedPoseId?: string, pinnedImageId?: string) =>
    apiRequest<{ userMessage: DirectorMessage; assistantMessage: DirectorMessage; shotScript?: string }>(
      sessions + '/' + id + '/chat', post({ message, pinnedPoseId, pinnedImageId })),
  save: (s: DirectorShot) => apiRequest<DirectorShot>(shots + s.shotId, put(s)),
  expand: (id: string) => apiRequest<Expansion & { shot: DirectorShot; translationWarning?: string }>(shots + id + '/expand', post({})),
  translate: (id: string, textZh?: string) => apiRequest<{ shot: DirectorShot; status: string; upstreamError?: { message: string } }>(
    shots + id + '/translate-en', post({ textZh })),
  render: (id: string) => apiRequest<{ shot: DirectorShot; run: LoraRun }>(shots + id + '/render', post({ confirmed: true })),
};
