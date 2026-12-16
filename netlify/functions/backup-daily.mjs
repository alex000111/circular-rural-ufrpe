// Scheduled Netlify Function: one backup per day of the full state (minus login sessions),
// kept for 14 days in the "circular-ufrpe-backups" Blobs store. Visible in the admin panel → Backups.
import { runDailyBackup } from './api.mjs';

export default async function handler() {
  const key = await runDailyBackup();
  console.log(key ? `[backup] criado ${key}` : '[backup] o backup de hoje já existe');
  return new Response(null, { status: 204 });
}

// 06:00 UTC = 03:00 in Recife (no buses running).
export const config = { schedule: '0 6 * * *' };
