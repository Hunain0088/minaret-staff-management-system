import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { notFound } from '../lib/errors.js';
import { developerOnly, FEATURES, releasedFeatures, saveReleased } from '../lib/features.js';
import { body, requireReauth, requireUser, route } from '../middleware/http.js';

export const developer = Router();
developer.use(requireUser, developerOnly);
developer.get('/features', route(async () => { const r = await releasedFeatures(); return FEATURES.map((f) => ({ ...f, released: r.includes(f.key) })); }));
/** From here on everybody whose access allows it can use the feature, or only the Developer again. */
developer.post('/features/:key', requireReauth, route(async (req) => {
  const { released } = body(req, z.object({ released: z.boolean() })), f = FEATURES.find((x) => x.key === req.params.key);
  if (!f) throw notFound('Feature');
  await saveReleased([...(await releasedFeatures()).filter((k) => k !== f.key && FEATURES.some((x) => x.key === k)), ...(released ? [f.key] : [])]);
  await audit(req, { action: released ? 'FEATURE_RELEASED' : 'FEATURE_WITHDRAWN', entity: 'SystemSetting', detail: { feature: f.title } });
}));
