const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json());

// Supabase
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY
);

// ── Health Check ──
app.get('/', (req, res) => {
  res.json({ status: 'ClientHunt API running ✅', version: '1.0.0' });
});

// ══════════════════════════════════════
// LEADS API
// ══════════════════════════════════════

// Get all leads
app.get('/api/leads', async (req, res) => {
  const { data, error } = await supabase
    .from('leads')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// Add single lead
app.post('/api/leads', async (req, res) => {
  const { name, email, phone, country, source, status } = req.body;
  const { data, error } = await supabase
    .from('leads')
    .insert([{ name, email, phone, country, source, status: status || 'new' }])
    .select();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data[0]);
});

// Add multiple leads (bulk)
app.post('/api/leads/bulk', async (req, res) => {
  const { leads } = req.body;
  const { data, error } = await supabase
    .from('leads')
    .insert(leads)
    .select();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ added: data.length, leads: data });
});

// Update lead status
app.patch('/api/leads/:id', async (req, res) => {
  const { id } = req.params;
  const { data, error } = await supabase
    .from('leads')
    .update(req.body)
    .eq('id', id)
    .select();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data[0]);
});

// Delete lead
app.delete('/api/leads/:id', async (req, res) => {
  const { error } = await supabase.from('leads').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ deleted: true });
});

// ══════════════════════════════════════
// SCRAPER API
// ══════════════════════════════════════

app.post('/api/scrape', async (req, res) => {
  const { keyword, country, source } = req.body;

  if (!keyword) return res.status(400).json({ error: 'Keyword required' });

  try {
    const results = [];

    // Google Custom Search
    if (source === 'Google Search' || source === 'Both') {
      const query = country && country !== '🌍 All Countries'
        ? `${keyword} email contact site:${country.toLowerCase().includes('usa') ? '.com' : country.toLowerCase().includes('uk') ? '.co.uk' : country.toLowerCase().includes('canada') ? '.ca' : '.com'}`
        : `${keyword} email contact`;

      const googleRes = await axios.get('https://www.googleapis.com/customsearch/v1', {
        params: {
          key: process.env.GOOGLE_API_KEY,
          cx: process.env.GOOGLE_CX,
          q: query,
          num: 10
        }
      });

      if (googleRes.data.items) {
        for (const item of googleRes.data.items) {
          // Extract emails from snippet
          const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
          const emails = item.snippet?.match(emailRegex) || [];
          const phoneRegex = /[\+]?[(]?[0-9]{3}[)]?[-\s\.]?[0-9]{3}[-\s\.]?[0-9]{4,6}/g;
          const phones = item.snippet?.match(phoneRegex) || [];

          results.push({
            name: item.title,
            website: item.link,
            email: emails[0] || null,
            phone: phones[0] || null,
            country: country || 'Unknown',
            source: 'Google',
            status: emails[0] ? 'valid' : 'no_email'
          });
        }
      }
    }

    res.json({ found: results.length, results });

  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'Scrape failed', detail: err.message });
  }
});

// ══════════════════════════════════════
// EMAIL API (Brevo)
// ══════════════════════════════════════

app.post('/api/email/send', async (req, res) => {
  const { recipients, subject, body, from_email, from_name } = req.body;

  if (!recipients || !subject || !body) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  try {
    const brevoRes = await axios.post(
      'https://api.brevo.com/v3/smtp/email',
      {
        sender: { name: from_name || 'SLP Tech', email: from_email || 'sadekur@slptech.net' },
        to: recipients.map(r => ({ email: r.email, name: r.name || r.email })),
        subject,
        htmlContent: body,
        params: {}
      },
      {
        headers: {
          'api-key': process.env.BREVO_API_KEY,
          'Content-Type': 'application/json'
        }
      }
    );

    // Log to Supabase
    await supabase.from('email_logs').insert(
      recipients.map(r => ({
        recipient_email: r.email,
        recipient_name: r.name,
        subject,
        status: 'sent',
        sent_at: new Date().toISOString()
      }))
    );

    res.json({ sent: recipients.length, messageId: brevoRes.data.messageId });

  } catch (err) {
    res.status(500).json({ error: 'Email send failed', detail: err.message });
  }
});

// ══════════════════════════════════════
// EMAIL TRACKING
// ══════════════════════════════════════

// Tracking pixel
app.get('/api/track/open/:log_id', async (req, res) => {
  await supabase
    .from('email_logs')
    .update({ opened: true, opened_at: new Date().toISOString() })
    .eq('id', req.params.log_id);

  // Return 1x1 transparent pixel
  const pixel = Buffer.from(
    'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'
  );
  res.set('Content-Type', 'image/gif');
  res.send(pixel);
});

// Get tracking stats
app.get('/api/track/stats', async (req, res) => {
  const { data, error } = await supabase
    .from('email_logs')
    .select('*')
    .order('sent_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });

  const total = data.length;
  const opened = data.filter(d => d.opened).length;
  const replied = data.filter(d => d.replied).length;

  res.json({
    total_sent: total,
    total_opened: opened,
    open_rate: total ? Math.round((opened / total) * 100) : 0,
    replied,
    reply_rate: total ? Math.round((replied / total) * 100) : 0,
    logs: data
  });
});

// ══════════════════════════════════════
// BLACKLIST API
// ══════════════════════════════════════

app.get('/api/blacklist', async (req, res) => {
  const { data, error } = await supabase.from('blacklist').select('*');
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.post('/api/blacklist', async (req, res) => {
  const { email, reason } = req.body;
  const { data, error } = await supabase
    .from('blacklist')
    .insert([{ email, reason: reason || 'manual' }])
    .select();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data[0]);
});

app.delete('/api/blacklist/:id', async (req, res) => {
  const { error } = await supabase.from('blacklist').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ deleted: true });
});

// ══════════════════════════════════════
// USERS / LICENSE API
// ══════════════════════════════════════

// Verify license + device
app.post('/api/auth/verify', async (req, res) => {
  const { email, hardware_id, ip } = req.body;

  const { data: user, error } = await supabase
    .from('users')
    .select('*')
    .eq('email', email)
    .single();

  if (error || !user) return res.status(404).json({ error: 'User not found' });
  if (user.status === 'blocked') return res.status(403).json({ error: 'Account blocked' });

  // Check device
  const devices = user.devices || [];
  const knownDevice = devices.find(d => d.hardware_id === hardware_id);

  if (!knownDevice) {
    if (devices.length >= 2) {
      // Log blocked attempt
      await supabase.from('users').update({
        blocked_attempts: (user.blocked_attempts || 0) + 1
      }).eq('id', user.id);
      return res.status(403).json({ error: 'Device limit reached. Contact support.' });
    }
    // Register new device
    devices.push({ hardware_id, ip, added_at: new Date().toISOString() });
    await supabase.from('users').update({ devices }).eq('id', user.id);
  }

  res.json({ authorized: true, user: { name: user.name, email: user.email, plan: user.plan } });
});

// Admin: get all users
app.get('/api/admin/users', async (req, res) => {
  const { data, error } = await supabase.from('users').select('*');
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// Admin: unlock device
app.post('/api/admin/unlock/:user_id', async (req, res) => {
  const { data: user } = await supabase
    .from('users').select('*').eq('id', req.params.user_id).single();

  const devices = (user.devices || []).slice(0, 2);
  const { error } = await supabase
    .from('users')
    .update({ devices, status: 'active', blocked_attempts: 0 })
    .eq('id', req.params.user_id);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ unlocked: true });
});

// ══════════════════════════════════════
// AI SUBJECT LINE (Gemini)
// ══════════════════════════════════════

app.post('/api/ai/subjects', async (req, res) => {
  const { description } = req.body;
  if (!description) return res.status(400).json({ error: 'Description required' });

  try {
    const geminiRes = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        contents: [{
          parts: [{
            text: `Generate 5 highly effective cold email subject lines for this service: "${description}". 
            Make them curiosity-driven, personalized with {{first_name}} or {{company}} where appropriate.
            Return ONLY a JSON array like: [{"subject": "...", "tag": "High Impact"}, ...]
            Tags should be one of: High Impact, Curiosity, FOMO, Value Offer, Casual`
          }]
        }]
      }
    );

    const text = geminiRes.data.candidates[0].content.parts[0].text;
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    const subjects = jsonMatch ? JSON.parse(jsonMatch[0]) : [];
    res.json({ subjects });

  } catch (err) {
    res.status(500).json({ error: 'AI generation failed', detail: err.message });
  }
});

// ══════════════════════════════════════
// START SERVER
// ══════════════════════════════════════

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`ClientHunt API running on port ${PORT}`));
