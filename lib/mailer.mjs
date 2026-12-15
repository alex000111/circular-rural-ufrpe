// Optional transactional e-mail (verification codes). Zero dependencies: uses the Resend HTTP API via fetch.
// Configure in production:
//   RESEND_API_KEY="re_..."            (https://resend.com — free tier is enough for a campus app)
//   ONDE_MAIL_FROM="Onde? UFRPE <nao-responda@seu-dominio>"
// Without RESEND_API_KEY the code is only printed in the server log (useful locally).

export function createMailerFromEnv(env = process.env) {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  if (!apiKey) return null;
  const from = String(env.ONDE_MAIL_FROM || 'Onde? UFRPE <onboarding@resend.dev>').trim();
  return {
    async send({ to, subject, text }) {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, text })
      });
      if (!resp.ok) {
        const detail = await resp.text().catch(() => '');
        throw new Error(`Resend HTTP ${resp.status} ${detail.slice(0, 200)}`);
      }
    }
  };
}
