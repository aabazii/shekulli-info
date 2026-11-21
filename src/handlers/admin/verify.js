import { adminJson, cors, requireAdmin } from '../../lib/response.js';

export async function handleVerify(request, env) {
  if (request.method === 'OPTIONS') return cors();
  const denied = await requireAdmin(request, env);
  if (denied) return denied;
  return adminJson({ ok: true });
}
