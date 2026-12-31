const PUBLISHOS = 'https://publishos-eosin.vercel.app';
const ORIGIN = 'https://www.zaypos.co.uk';
const BREVO = 'https://api.brevo.com/v3/smtp/email';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/\n/g, '<br>');

async function sendEmail(apiKey, from, fromName, to, subject, html, extra) {
  return fetch(BREVO, {
    method: 'POST',
    headers: { 'accept': 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ sender: { name: fromName, email: from }, to: [{ email: to }], subject, htmlContent: html, ...extra })
  });
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', ORIGIN);
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);

  // Verify Cloudflare Turnstile CAPTCHA
  const turnstileToken = req.body['cf-turnstile-response'];
  if (!turnstileToken) return res.status(400).json({ error: 'CAPTCHA verification required' });
  try {
    const turnstileRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.TURNSTILE_SECRET_KEY, response: turnstileToken })
    });
    const turnstileData = await turnstileRes.json();
    if (!turnstileData.success) return res.status(200).json({ ok: false, error: 'Verification failed' });
  } catch(e) {
    console.log('Turnstile verification error:', e.message);
    return res.status(200).json({ ok: false, error: 'Verification failed' });
  }

  const { name, email, organisation, company, phone, type, message, requirements, subject, businessType } = req.body;
  const cName = name || '';
  const cEmail = email || '';
  if (!cEmail) return res.status(400).json({ error: 'Email required' });

  const ref = 'POS-' + Date.now().toString(36).toUpperCase().slice(-6);
  const cCompany = company || organisation || '';
  const cMsg = [subject && 'Subject: ' + subject, businessType && 'Business type: ' + businessType, message || requirements].filter(Boolean).join('\n');
  let saved = false; // true once the lead is stored or the team has been emailed
  console.log('New enquiry:', ref, { name: cName, email: cEmail, type });

  let enriched = {};
  if (process.env.SEAMLESS_API_KEY) {
    try {
      const r = await fetch('https://api.seamless.ai/v1/contacts/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + process.env.SEAMLESS_API_KEY },
        body: JSON.stringify({ email: cEmail, company_name: cCompany || undefined })
      });
      if (r.ok) { const d = await r.json(); if (d.data?.[0]) { const c = d.data[0]; enriched = { job_title: c.job_title||'', company: c.company_name||'', linkedin: c.linkedin_url||'', company_size: c.company_employee_count||'', industry: c.industry||'' }; } }
    } catch(e) { console.log('Seamless failed:', e.message); }
  }

  try {
    const r = await fetch(PUBLISHOS + '/api/pipeline/intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': ORIGIN },
      body: JSON.stringify({ name: cName, email: cEmail, company: enriched.company||cCompany, phone: phone||'', jobTitle: enriched.job_title||'', product: 'zaypos', source: type||'contact-form', notes: cMsg })
    });
    // 409 means we already hold this person, but this new message was not stored.
    saved = r.ok;
    if (!r.ok) console.log('PublishOS did not store', ref, r.status);
  } catch(e) { console.log('PublishOS failed:', e.message); }

  const brevoKey = process.env.BREVO_API_KEY;
  if (brevoKey) {
    if (process.env.NOTIFY_EMAIL) {
      try {
        const eRows = Object.keys(enriched).length > 0 ? `<tr><td colspan=2 style="font-weight:700;color:#059669;padding:8px 0;">Seamless.ai</td></tr><tr><td>Job Title:</td><td>${enriched.job_title||'-'}</td></tr><tr><td>Company Size:</td><td>${enriched.company_size||'-'}</td></tr>` : '';
        const r = await sendEmail(brevoKey, 'hello@zaypos.co.uk', 'ZayPOS', process.env.NOTIFY_EMAIL, `[${ref}] New ${type||'enquiry'} from ${cName} — ZayPOS`, `<div style="font-family:Arial;max-width:600px;"><div style="background:#059669;padding:1rem 1.5rem;border-radius:8px 8px 0 0;"><h2 style="color:white;margin:0;">New enquiry [${ref}] — zaypos.co.uk</h2></div><div style="background:#ECFDF5;padding:1rem 1.5rem;border-radius:0 0 8px 8px;"><table style="font-size:14px;width:100%;"><tr><td width=140><b>Name:</b></td><td>${esc(cName)}</td></tr><tr><td><b>Email:</b></td><td>${esc(cEmail)}</td></tr><tr><td><b>Company:</b></td><td>${esc(cCompany||'-')}</td></tr><tr><td><b>Phone:</b></td><td>${esc(phone||'-')}</td></tr><tr><td><b>Message:</b></td><td>${esc(cMsg||'-')}</td></tr>${eRows}</table></div></div>`);
        saved = saved || r.ok;
      } catch(e) { console.log('Notify failed:', e.message); }
    }
    if (saved) {
    const firstName = String(cName || '').trim().split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '').slice(0, 40);
    const autoReplyText = `${firstName ? `Hi ${firstName}` : 'Hello'},

Thank you for contacting ZayPOS. We have your message and will reply within 4 business hours.

If you want to add anything, just reply to this email.

The ZayPOS team
hello@zaypos.co.uk
www.zaypos.co.uk

Zayn Productions Ltd, company number 16892199, 1 Alvin Street, Gloucester, GL1 3EJ`;
    const autoReplyHtml = `<p>${autoReplyText.replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>')}</p>`;
    try { await sendEmail(brevoKey, 'hello@zaypos.co.uk', 'ZayPOS', cEmail, 'Your message to ZayPOS', autoReplyHtml, { textContent: autoReplyText, replyTo: { email: 'hello@zaypos.co.uk' } }); } catch(e) { console.log('Auto-reply failed:', e.message); }
    }
  }

  if (!saved) return res.status(502).json({ ok: false, error: 'not_saved' });
  return res.status(200).json({ ok: true, ref });
}
