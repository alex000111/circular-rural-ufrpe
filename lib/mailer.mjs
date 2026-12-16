// Optional transactional e-mail (verification codes). Zero dependencies: plain fetch to an HTTP API.
//
// Option A — Brevo (no own domain needed; free plan: 300 e-mails/day):
//   BREVO_API_KEY="xkeysib-..."
//   ONDE_MAIL_FROM_EMAIL="seu-email-verificado@exemplo.com"   (sender confirmed in Brevo → Senders)
//   ONDE_MAIL_FROM_NAME="Onde? Circular UFRPE"                (optional)
//
// Option B — Resend (needs a verified domain to e-mail other people):
//   RESEND_API_KEY="re_..."
//   ONDE_MAIL_FROM="Onde? UFRPE <nao-responda@seu-dominio>"
//
// Without any key the code is only printed in the server log (useful locally).

function brevoMailer(env) {
  const apiKey = String(env.BREVO_API_KEY || '').trim();
  const fromEmail = String(env.ONDE_MAIL_FROM_EMAIL || '').trim();
  if (!apiKey || !fromEmail) return null;
  const fromName = String(env.ONDE_MAIL_FROM_NAME || 'Onde? Circular UFRPE').trim();
  return {
    provider: 'brevo',
    async send({ to, subject, text }) {
      const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sender: { name: fromName, email: fromEmail }, to: [{ email: to }], subject, textContent: text })
      });
      if (!resp.ok) {
        const detail = await resp.text().catch(() => '');
        throw new Error(`Brevo HTTP ${resp.status} ${detail.slice(0, 200)}`);
      }
    }
  };
}

function resendMailer(env) {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  if (!apiKey) return null;
  const from = String(env.ONDE_MAIL_FROM || 'Onde? UFRPE <onboarding@resend.dev>').trim();
  return {
    provider: 'resend',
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

export function createMailerFromEnv(env = process.env) {
  return brevoMailer(env) || resendMailer(env);
}
