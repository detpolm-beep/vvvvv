// Express server with PostgreSQL
const express = require('express');
const path = require('path');
const { Pool } = require('pg');
require('dotenv').config(); // Load .env file
const app = express();

const PORT = process.env.PORT || 3000;

// PostgreSQL connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '') ? false : { rejectUnauthorized: false }
});

// Initialize database tables
async function initDB() {
  try {
    console.log('🔄 Initializing database...');
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS teachers (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100),
        email VARCHAR(100) UNIQUE,
        password_hash VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS students (
        id SERIAL PRIMARY KEY,
        teacher_id INTEGER REFERENCES teachers(id),
        name VARCHAR(100),
        coins INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS transactions (
        id SERIAL PRIMARY KEY,
        student_id INTEGER REFERENCES students(id),
        amount INTEGER,
        type VARCHAR(20),
        description VARCHAR(200),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value JSONB,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    console.log('✅ Database initialized');
  } catch (err) {
    console.error('❌ Database init error:', err);
  }
}

initDB();

// Middleware
app.use(express.json({ limit: '25mb' }));

// Shared key-value storage (replaces per-browser localStorage)
app.get('/api/kv', async (req, res) => {
  try {
    const result = await pool.query('SELECT key, value FROM kv_store');
    const data = {};
    result.rows.forEach(r => { data[r.key] = r.value; });
    res.set('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/kv/:key', async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO kv_store (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [req.params.key, JSON.stringify(req.body.value ?? null)]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// SEO: robots.txt and sitemap.xml (built from the request host)
function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  return `${proto}://${req.headers['x-forwarded-host'] || req.get('host')}`;
}
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${baseUrl(req)}/sitemap.xml\n`
  );
});
app.get('/sitemap.xml', (req, res) => {
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${baseUrl(req)}/</loc></url>\n</urlset>\n`
  );
});

app.use(express.static(__dirname));

// API Routes

// Teacher login
app.post('/api/teacher/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const result = await pool.query('SELECT * FROM teachers WHERE email = $1', [email]);
    
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Simple password check (in production use bcrypt)
    if (result.rows[0].password_hash !== password) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    res.json({ success: true, teacher: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Teacher register
app.post('/api/teacher/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    const result = await pool.query(
      'INSERT INTO teachers (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email',
      [name, email, password]
    );
    res.json({ success: true, teacher: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add student
app.post('/api/students', async (req, res) => {
  try {
    const { teacher_id, name } = req.body;
    const result = await pool.query(
      'INSERT INTO students (teacher_id, name) VALUES ($1, $2) RETURNING *',
      [teacher_id, name]
    );
    res.json({ success: true, student: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get students by teacher
app.get('/api/students/:teacher_id', async (req, res) => {
  try {
    const { teacher_id } = req.params;
    const result = await pool.query('SELECT * FROM students WHERE teacher_id = $1', [teacher_id]);
    res.json({ students: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add coin transaction
app.post('/api/transactions', async (req, res) => {
  try {
    const { student_id, amount, type, description } = req.body;
    const result = await pool.query(
      'INSERT INTO transactions (student_id, amount, type, description) VALUES ($1, $2, $3, $4) RETURNING *',
      [student_id, amount, type, description]
    );
    
    // Update student coins
    await pool.query('UPDATE students SET coins = coins + $1 WHERE id = $2', [amount, student_id]);
    
    res.json({ success: true, transaction: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get student coins history
app.get('/api/transactions/:student_id', async (req, res) => {
  try {
    const { student_id } = req.params;
    const result = await pool.query('SELECT * FROM transactions WHERE student_id = $1 ORDER BY created_at DESC', [student_id]);
    res.json({ transactions: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== FREE AI TEST GENERATOR ENDPOINT =====
function normalizeAiQuestions(rawList) {
  if (!Array.isArray(rawList)) return [];
  const valid = [];
  for (const item of rawList) {
    if (!item || typeof item.q !== 'string' || !Array.isArray(item.options) || item.options.length < 4) continue;
    const opts = item.options.slice(0, 4).map(o => String(o || '').trim());
    if (opts.some(o => !o)) continue;
    let ans = parseInt(item.answer, 10);
    if (isNaN(ans) || ans < 0 || ans > 3) ans = 0;

    // Shuffle options so correct answer position varies
    const indexed = opts.map((text, idx) => ({ text, ok: idx === ans }));
    for (let i = indexed.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indexed[i], indexed[j]] = [indexed[j], indexed[i]];
    }
    valid.push({
      q: item.q.trim(),
      options: indexed.map(x => x.text),
      answer: indexed.findIndex(x => x.ok),
      explain: item.explain ? String(item.explain).trim() : ''
    });
  }
  return valid;
}

function parseQuestionsJson(text) {
  if (!text) return [];
  const cleaned = String(text).replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return normalizeAiQuestions(parsed);
    if (parsed && Array.isArray(parsed.questions)) return normalizeAiQuestions(parsed.questions);
  } catch {}
  const match = cleaned.match(/\{[\s\S]*"questions"[\s\S]*\}/) || cleaned.match(/\[[\s\S]*\]/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed)) return normalizeAiQuestions(parsed);
      if (parsed && Array.isArray(parsed.questions)) return normalizeAiQuestions(parsed.questions);
    } catch {}
  }
  return [];
}

async function callFreePollinations(prompt, systemPrompt) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.POLLINATIONS_API_KEY) {
      headers['Authorization'] = `Bearer ${process.env.POLLINATIONS_API_KEY}`;
    }
    const res = await fetch('https://text.pollinations.ai/', {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt }
        ],
        model: 'openai',
        jsonMode: true
      })
    });
    if (!res.ok) return { ok: false, status: res.status };
    const text = await res.text();
    const questions = parseQuestionsJson(text);
    return { ok: questions.length > 0, questions, source: 'pollinations_ai' };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiIfConfigured(prompt, systemPrompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { ok: false };
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${prompt}` }] }],
        generationConfig: { responseMimeType: 'application/json' }
      })
    });
    if (!res.ok) return { ok: false };
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const questions = parseQuestionsJson(text);
    return { ok: questions.length > 0, questions, source: 'gemini_ai' };
  } catch {
    return { ok: false };
  }
}

async function fetchWikiTopicFacts(topic, lang = 'uz') {
  try {
    const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(topic)}&format=json&srlimit=2`;
    const sRes = await fetch(searchUrl, { headers: { 'User-Agent': 'CashierCRM/1.0' } });
    if (!sRes.ok) return null;
    const sData = await sRes.json();
    const hit = sData?.query?.search?.[0];
    if (!hit) return null;
    const sumUrl = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(hit.title)}`;
    const sumRes = await fetch(sumUrl, { headers: { 'User-Agent': 'CashierCRM/1.0' } });
    if (!sumRes.ok) return null;
    const sumData = await sumRes.json();
    if (!sumData?.extract) return null;
    return { title: sumData.title || hit.title, extract: sumData.extract, lang };
  } catch {
    return null;
  }
}

function buildQuestionsFromWiki(topic, subjectLabel, wiki, count) {
  if (!wiki || !wiki.extract) return [];
  const sentences = wiki.extract
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length >= 25 && s.length <= 240);
  if (!sentences.length) return [];

  const questions = [];
  for (let i = 0; i < Math.min(count, sentences.length); i++) {
    const fact = sentences[i];
    const wrongPool = [
      `${topic} faqat badiiy to'qima bo'lib, ${subjectLabel} faniga aloqasi yo'q.`,
      `${topic} tushunchasi amaliyotda umuman qo'llanilmaydi va tasdiqlanmagan.`,
      `Bu atama faqat kompyuter o'yinlari uchun yaratilgan sun'iy nomdir.`
    ];
    questions.push(...normalizeAiQuestions([{
      q: `"${wiki.title}" (${subjectLabel}) mavzusi bo'yicha qaysi ma'lumot to'g'ri?`,
      options: [fact, ...wrongPool],
      answer: 0,
      explain: fact
    }]));
  }
  return questions;
}

app.post('/api/ai/generate-test', async (req, res) => {
  try {
    const topic = String(req.body?.topic || '').trim();
    const subject = String(req.body?.subject || 'ingliz_tili').trim();
    const subjectLabel = String(req.body?.subjectLabel || subject).trim();
    const difficulty = String(req.body?.difficulty || 'orta').trim();
    const count = Math.min(15, Math.max(1, parseInt(req.body?.count, 10) || 5));

    if (!topic) return res.status(400).json({ error: 'Mavzu kiritilmadi' });

    const systemPrompt =
      'You are an expert school/course teacher. Return ONLY a valid JSON object with shape {"questions":[{"q":"question text","options":["opt1","opt2","opt3","opt4"],"answer":0,"explain":"brief explanation"}]}. No markdown, no extra text. Every question MUST be strictly about the requested topic and subject.';
    const userPrompt =
      `Generate exactly ${count} multiple-choice test questions in Uzbek (or target language examples if the subject is Ingliz tili or Turk tili, with Uzbek instructions) strictly about the topic "${topic}" in the subject "${subjectLabel}" at "${difficulty}" difficulty. Every question must directly test knowledge of "${topic}". Include 4 realistic options and accurate "answer" index (0-3) and short "explain" in Uzbek.`;

    // 1. Optional Gemini key
    const gem = await callGeminiIfConfigured(userPrompt, systemPrompt);
    if (gem.ok) return res.json({ success: true, questions: gem.questions.slice(0, count), source: gem.source });

    // 2. Free no-key Pollinations AI
    const pol = await callFreePollinations(userPrompt, systemPrompt);
    if (pol.ok) return res.json({ success: true, questions: pol.questions.slice(0, count), source: pol.source });

    // 3. Free Wikipedia topic knowledge extractor fallback
    const wikiUz = await fetchWikiTopicFacts(topic, 'uz');
    const wiki = wikiUz || await fetchWikiTopicFacts(topic, 'en');
    const wikiQs = buildQuestionsFromWiki(topic, subjectLabel, wiki, count);
    if (wikiQs.length > 0) {
      return res.json({ success: true, questions: wikiQs, source: 'wiki_ai', wikiTitle: wiki.title });
    }

    return res.json({ success: false, questions: [], source: 'none' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
//  TELEGRAM OTA-ONA BOTI (POLLING & NOTIFICATIONS)
// ============================================================
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '9072966247:AAEwpuJD23bVL84uScuPerodw_V1gTEAfkA';

async function tgApi(method, body) {
  if (!TELEGRAM_BOT_TOKEN) return null;
  try {
    const resp = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    return await resp.json();
  } catch (e) {
    return null;
  }
}

async function getKvJson(key, fallback) {
  try {
    const r = await pool.query('SELECT value FROM kv_store WHERE key = $1', [key]);
    if (r.rows.length > 0 && r.rows[0].value) {
      return typeof r.rows[0].value === 'string' ? JSON.parse(r.rows[0].value) : r.rows[0].value;
    }
  } catch (e) {}
  return fallback;
}

async function setKvJson(key, val) {
  try {
    await pool.query(
      'INSERT INTO kv_store (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
      [key, JSON.stringify(val)]
    );
  } catch (e) {}
}

app.post('/api/tg/notify', async (req, res) => {
  const { studentId, message } = req.body || {};
  if (!studentId || !message) return res.json({ ok: false });
  const links = await getKvJson('csh_tg_links', {});
  const chatIds = Array.isArray(links[studentId]) ? links[studentId] : [];
  for (const chatId of chatIds) {
    await tgApi('sendMessage', { chat_id: chatId, text: message, parse_mode: 'HTML' });
  }
  res.json({ ok: true, sent: chatIds.length });
});

// Helper: check if student paid for month (supports both Array and Object shapes)
function isPaidForMonthServer(payments, studentId, monthKey, st) {
  if (Array.isArray(payments)) {
    const rec = payments.find(p => p && p.studentId === studentId && p.month === monthKey);
    return Boolean((rec && rec.paid) || (st && st.paid));
  }
  if (payments && typeof payments === 'object') {
    const rec = payments[`${studentId}_${monthKey}`] || payments[`${studentId}__${monthKey}`] || (payments[studentId] && payments[studentId][monthKey]) || null;
    return Boolean((rec && rec.paid) || (st && st.paid));
  }
  return Boolean(st && st.paid);
}

function getIsoWeekKey(d) {
  const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const wk = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(wk).padStart(2, '0')}`;
}

function scheduleMatchesToday(daysStr, dayIndex) {
  if (!daysStr) return false;
  const s = String(daysStr).toLowerCase();
  if (s.includes('har kuni') || s.includes('every')) return true;
  const map = [
    ['yak', 'sun'],
    ['du', 'mon'],
    ['se', 'tue'],
    ['cho', 'wed'],
    ['pay', 'thu', 'pa'],
    ['ju', 'fri'],
    ['sha', 'sat', 'sh']
  ];
  const tokens = map[dayIndex] || [];
  return tokens.some(tok => {
    const re = new RegExp(`(^|[^a-zа-я])${tok}`, 'i');
    return re.test(s);
  });
}

async function sendWeeklyTelegramReports(force = false) {
  const links = await getKvJson('csh_tg_links', {});
  const students = await getKvJson('csh_students', []);
  const groups = await getKvJson('csh_groups', []);
  const attendance = await getKvJson('csh_attendance', []);
  const payments = await getKvJson('csh_payments', []);
  const now = new Date();
  const weekAgoMs = now.getTime() - 7 * 86400000;
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const scoreOf = (st) => Array.isArray(st.entries)
    ? st.entries.reduce((sum, e) => sum + (e.type === 'plus' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
    : (Number(st.score) || 0);

  let sentCount = 0;
  for (const st of students) {
    const chatIds = Array.isArray(links[st.id]) ? links[st.id] : [];
    if (!chatIds.length) continue;

    const total = scoreOf(st);
    const weeklyDelta = Array.isArray(st.entries)
      ? st.entries.filter(e => e && e.date && new Date(e.date).getTime() >= weekAgoMs)
          .reduce((sum, e) => sum + (e.type === 'plus' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
      : 0;

    const pool = st.groupId
      ? students.filter(x => x.groupId === st.groupId || (Array.isArray(x.groupIds) && x.groupIds.includes(st.groupId)))
      : students.filter(x => x.teacherId === st.teacherId);
    const ranked = [...pool].sort((a, b) => scoreOf(b) - scoreOf(a));
    const rank = Math.max(1, ranked.findIndex(x => x.id === st.id) + 1);
    const grp = groups.find(g => g.id === st.groupId);

    const weekAtt = attendance.filter(r => r && r.studentId === st.id && r.date && new Date(r.date).getTime() >= weekAgoMs);
    const present = weekAtt.filter(r => r.status === 'keldi' || r.status === 'sababli').length;
    const attPct = weekAtt.length ? Math.round((present / weekAtt.length) * 100) : 100;
    const isPaid = isPaidForMonthServer(payments, st.id, monthKey, st);

    const msg =
      `📊 <b>Haftalik Hisobot — ${st.name}</b>\n` +
      (grp ? `👥 Guruh: <b>${grp.name}</b>\n` : '') +
      `━━━━━━━━━━━━━━━\n` +
      `📈 Bu hafta: <b>${weeklyDelta >= 0 ? '+' : ''}${weeklyDelta} ball</b>\n` +
      `⭐ Jami ball: <b>${total}</b>\n` +
      `🏆 Reyting o'rni: <b>${rank}-o'rin / ${ranked.length}</b>\n` +
      `📅 Davomat (7 kun): <b>${attPct}%</b> (${weekAtt.length} dars)\n` +
      `💳 To'lov (${monthKey}): <b>${isPaid ? "✅ To'langan" : "❗ To'lanmagan"}</b>\n` +
      `━━━━━━━━━━━━━━━\n` +
      `🔥 Streak: ${st.streak || 0} kun`;

    for (const chatId of chatIds) {
      await tgApi('sendMessage', { chat_id: chatId, text: msg, parse_mode: 'HTML' });
      sentCount++;
    }
  }
  const meta = await getKvJson('csh_tg_meta', {});
  meta.lastWeeklyReportKey = getIsoWeekKey(now);
  meta.lastWeeklyReportAt = now.toISOString();
  meta.lastWeeklyReportSent = sentCount;
  await setKvJson('csh_tg_meta', meta);
  return { ok: true, sent: sentCount, force };
}

async function sendPaymentRemindersTelegram() {
  const links = await getKvJson('csh_tg_links', {});
  const students = await getKvJson('csh_students', []);
  const payments = await getKvJson('csh_payments', []);
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  let sent = 0;

  for (const st of students) {
    const chatIds = Array.isArray(links[st.id]) ? links[st.id] : [];
    if (!chatIds.length) continue;
    if (isPaidForMonthServer(payments, st.id, monthKey, st)) continue;
    const msg =
      `💳 <b>To'lov Eslatmasi</b>\n` +
      `👤 O'quvchi: <b>${st.name}</b>\n` +
      `📅 Oy: <b>${monthKey}</b>\n` +
      `⚠️ Ushbu oy uchun to'lov hali tasdiqlanmagan. Iltimos, o'qituvchi bilan bog'laning.`;
    for (const chatId of chatIds) {
      await tgApi('sendMessage', { chat_id: chatId, text: msg, parse_mode: 'HTML' });
      sent++;
    }
  }
  const meta = await getKvJson('csh_tg_meta', {});
  meta.lastPaymentReminderDate = now.toISOString().slice(0, 10);
  await setKvJson('csh_tg_meta', meta);
  return { ok: true, sent };
}

app.get('/api/tg/status', async (req, res) => {
  try {
    const links = await getKvJson('csh_tg_links', {});
    const meta = await getKvJson('csh_tg_meta', {});
    const settings = await getKvJson('csh_tg_settings', {
      weeklyEnabled: true,
      weeklyDay: 0,
      weeklyHour: 19,
      lessonReminderEnabled: true,
      paymentReminderEnabled: true,
      paymentReminderDay: 25
    });
    const linkedStudents = Object.keys(links).filter(k => Array.isArray(links[k]) && links[k].length > 0).length;
    res.json({ ok: true, linkedStudents, meta, settings });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/tg/send-weekly-now', async (req, res) => {
  try {
    const out = await sendWeeklyTelegramReports(true);
    res.json(out);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/tg/send-payment-reminders-now', async (req, res) => {
  try {
    const out = await sendPaymentRemindersTelegram();
    res.json(out);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

function startTelegramScheduler() {
  const tick = async () => {
    try {
      const settings = await getKvJson('csh_tg_settings', {
        weeklyEnabled: true,
        weeklyDay: 0,
        weeklyHour: 19,
        lessonReminderEnabled: true,
        paymentReminderEnabled: true,
        paymentReminderDay: 25
      });
      const meta = await getKvJson('csh_tg_meta', {});
      const now = new Date();
      const todayKey = now.toISOString().slice(0, 10);

      // 1) Weekly parent report (Friday=5 or Sunday=0, configurable hour)
      if (settings.weeklyEnabled !== false) {
        const targetDay = Number(settings.weeklyDay ?? 0);
        const targetHour = Number(settings.weeklyHour ?? 19);
        const wkKey = getIsoWeekKey(now);
        if (now.getDay() === targetDay && now.getHours() >= targetHour && meta.lastWeeklyReportKey !== wkKey) {
          await sendWeeklyTelegramReports(false);
        }
      }

      // 2) Payment due reminder (once a day from paymentReminderDay)
      if (settings.paymentReminderEnabled !== false) {
        const remDay = Number(settings.paymentReminderDay ?? 25);
        if (now.getDate() >= remDay && now.getHours() >= 10 && meta.lastPaymentReminderDate !== todayKey) {
          await sendPaymentRemindersTelegram();
        }
      }

      // 3) Lesson reminder ~1 hour before start
      if (settings.lessonReminderEnabled !== false) {
        const schedule = await getKvJson('csh_schedule', []);
        const students = await getKvJson('csh_students', []);
        const links = await getKvJson('csh_tg_links', {});
        const sentMap = (meta.lastLessonReminders && meta.lastLessonReminders.date === todayKey)
          ? meta.lastLessonReminders.ids || {}
          : {};
        let changed = false;
        const nowMin = now.getHours() * 60 + now.getMinutes();

        for (const item of schedule) {
          if (!item || !item.time || !scheduleMatchesToday(item.days, now.getDay())) continue;
          const m = String(item.time).match(/(\d{1,2}):(\d{2})/);
          if (!m) continue;
          const lessonMin = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
          const diff = lessonMin - nowMin;
          const key = item.id || `${item.groupId}_${item.time}`;
          if (diff >= 50 && diff <= 65 && !sentMap[key]) {
            const targets = students.filter(s =>
              (!item.groupId || s.groupId === item.groupId || (Array.isArray(s.groupIds) && s.groupIds.includes(item.groupId)))
            );
            for (const st of targets) {
              const chatIds = Array.isArray(links[st.id]) ? links[st.id] : [];
              for (const chatId of chatIds) {
                await tgApi('sendMessage', {
                  chat_id: chatId,
                  text: `⏰ <b>Dars Eslatmasi (1 soat qoldi)</b>\n👥 Guruh: <b>${item.groupName || 'Dars'}</b>\n🕐 Vaqt: <b>${item.time}</b>${item.room ? `\n🚪 Xona: <b>${item.room}</b>` : ''}`,
                  parse_mode: 'HTML'
                });
              }
            }
            sentMap[key] = true;
            changed = true;
          }
        }
        if (changed) {
          meta.lastLessonReminders = { date: todayKey, ids: sentMap };
          await setKvJson('csh_tg_meta', meta);
        }
      }
    } catch (e) {}
  };
  setTimeout(tick, 15000);
  setInterval(tick, 5 * 60 * 1000);
  console.log('⏰ Telegram avto-hisobot va eslatmalar rejalashtiruvchisi ishga tushdi!');
}

function startTelegramBot() {
  if (!TELEGRAM_BOT_TOKEN) return;
  let offset = 0;
  const poll = async () => {
    try {
      const data = await tgApi('getUpdates', { offset, timeout: 25 });
      if (data && data.ok && Array.isArray(data.result)) {
        for (const upd of data.result) {
          offset = upd.update_id + 1;
          const msg = upd.message;
          if (!msg || !msg.text || !msg.chat) continue;
          const chatId = msg.chat.id;
          const text = msg.text.trim();
          const menuKeyboard = {
            keyboard: [
              [{ text: "📊 Ballni ko'rish" }, { text: "📅 Davomat" }],
              [{ text: "📝 Imtihon natijalari" }, { text: "💳 To'lov holati" }],
              [{ text: "👥 Guruhlarim" }, { text: "📩 Habarlar & Takliflar" }],
              [{ text: "🏆 Yutuqlar & Streak" }]
            ],
            resize_keyboard: true
          };

          if (["📊 Ballni ko'rish", "📅 Davomat", "📝 Imtihon natijalari", "💳 To'lov holati", "👥 Guruhlarim", "📩 Habarlar & Takliflar", "🏆 Yutuqlar & Streak"].includes(text)) {
            const links = await getKvJson('csh_tg_links', {});
            const students = await getKvJson('csh_students', []);
            const linkedSid = Object.keys(links).reverse().find(sid => Array.isArray(links[sid]) && links[sid].includes(chatId) && students.some(s => s.id === sid));
            if (!linkedSid) {
              await tgApi('sendMessage', { chat_id: chatId, text: "❗ Avval o'quvchi ID sini yuborib ulaning." });
              continue;
            }
            const st = students.find(s => s.id === linkedSid);
            if (!st) {
              await tgApi('sendMessage', { chat_id: chatId, text: "❌ O'quvchi topilmadi." });
              continue;
            }
            if (text === "📊 Ballni ko'rish") {
              const totalScore = Array.isArray(st.entries)
                ? st.entries.reduce((sum, e) => sum + (e.type === 'plus' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
                : (st.score || 0);
              await tgApi('sendMessage', { chat_id: chatId, text: `👤 <b>${st.name}</b>\n⭐ Joriy ball: <b>${totalScore}</b>`, parse_mode: 'HTML', reply_markup: menuKeyboard });
            } else if (text === "📅 Davomat") {
              const att = (await getKvJson('csh_attendance', [])).filter(r => r.studentId === st.id);
              const pres = att.filter(r => r.status === 'keldi').length;
              const pct = att.length ? Math.round((pres / att.length) * 100) : 100;
              const last5 = att.slice(-5).reverse().map(r => `• ${r.date}: ${r.status === 'keldi' ? '✅ Keldi' : (r.status === 'sababli' ? '📝 Sababli' : (r.status === 'kechikdi' ? '⏰ Kechikdi (-3)' : '❌ Kelmadi (-10)'))}`).join('\n');
              await tgApi('sendMessage', { chat_id: chatId, text: `📅 <b>Davomat (${pct}%)</b>\n${last5 || 'Hali qaydlar yo\'q'}`, parse_mode: 'HTML', reply_markup: menuKeyboard });
            } else if (text === "📝 Imtihon natijalari") {
              const ex = (await getKvJson('csh_exam_results', [])).filter(r => r.studentId === st.id);
              const list = ex.slice(-5).reverse().map(r => `• ${r.examTitle}: <b>${r.score} ball</b>`).join('\n');
              await tgApi('sendMessage', { chat_id: chatId, text: `📝 <b>Imtihon natijalari</b>\n${list || 'Hali natijalar yo\'q'}`, parse_mode: 'HTML', reply_markup: menuKeyboard });
            } else if (text === "👥 Guruhlarim") {
              const allGroups = await getKvJson('csh_groups', []);
              const teachers = await getKvJson('csh_teachers', []);
              const joinedIds = Array.isArray(st.groupIds) ? [...st.groupIds] : [];
              if (st.groupId && !joinedIds.includes(st.groupId)) joinedIds.push(st.groupId);
              const myGroups = allGroups.filter(g => joinedIds.includes(g.id));
              if (!myGroups.length) {
                await tgApi('sendMessage', { chat_id: chatId, text: "👥 Siz hali birorta guruhga qo'shilmagansiz.", reply_markup: menuKeyboard });
              } else {
                const lines = myGroups.map(g => {
                  const tc = teachers.find(t => t.id === g.teacherId);
                  const isPrimaryGroup = st.groupId === g.id;
                  const isSameTeacher = !g.teacherId || !st.teacherId || st.teacherId === g.teacherId;
                  const teacherGroupIds = g.teacherId
                    ? allGroups.filter(gr => gr.teacherId === g.teacherId).map(gr => gr.id)
                    : [];
                  const isSingleSameTeacherGroup = isSameTeacher && !st.groupId && Array.isArray(st.groupIds) &&
                    st.groupIds.filter(gid => teacherGroupIds.includes(gid)).length === 1 &&
                    st.groupIds.includes(g.id);
                  const allowUntaggedPrimary = (isPrimaryGroup && isSameTeacher) || isSingleSameTeacherGroup;
                  const gScore = Array.isArray(st.entries)
                    ? st.entries.filter(e => {
                        if (!e) return false;
                        if (e.groupId) return e.groupId === g.id;
                        if (g.teacherId && e.role === 'teacher' && e.givenBy && e.givenBy !== g.teacherId) return false;
                        return allowUntaggedPrimary;
                      }).reduce((s, e) => s + (e.type === 'plus' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
                    : 0;
                  return `• <b>${g.name}</b> (Ustoz: ${tc ? tc.name : 'Ustoz'}) — <b>${gScore >= 0 ? '+' : ''}${gScore} ball</b>`;
                }).join('\n');
                await tgApi('sendMessage', { chat_id: chatId, text: `👥 <b>Mening Guruhlarim:</b>\n${lines}`, parse_mode: 'HTML', reply_markup: menuKeyboard });
              }
            } else if (text === "📩 Habarlar & Takliflar") {
              const invites = (await getKvJson('csh_group_invites', [])).filter(i => i.studentId === st.id && i.status === 'pending');
              const notifs = (await getKvJson('csh_notifications', [])).filter(n => n.toId === st.id).slice(0, 5);
              let out = '';
              if (invites.length) {
                out += `🔔 <b>Guruh takliflari (${invites.length}):</b>\n` + invites.map(i => `• "${i.groupName}" (Ustoz: ${i.teacherName}) — saytdan qabul qiling`).join('\n') + '\n\n';
              }
              if (notifs.length) {
                out += `📩 <b>So'nggi habarlar:</b>\n` + notifs.map(n => `• ${n.reason || 'Xabar'}`).join('\n');
              }
              await tgApi('sendMessage', { chat_id: chatId, text: out || '📭 Yangi habarlar va takliflar yo\'q.', parse_mode: 'HTML', reply_markup: menuKeyboard });
            } else if (text === "🏆 Yutuqlar & Streak") {
              const totalScore = Array.isArray(st.entries)
                ? st.entries.reduce((sum, e) => sum + (e.type === 'plus' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
                : (st.score || 0);
              const badges = [];
              if (totalScore >= 10) badges.push("🌱 Boshlang'ich (10+ ball)");
              if (totalScore >= 50) badges.push("🔥 Faol (50+ ball)");
              if (totalScore >= 100) badges.push("👑 Super O'quvchi (100+)");
              await tgApi('sendMessage', {
                chat_id: chatId,
                text: `🏆 <b>Yutuqlar & Streak</b>\n🔥 Kunlik streak: <b>${st.streak || 0} kun</b>\n\n${badges.length ? badges.join('\n') : 'Hali yutuqlar yo\'q'}`,
                parse_mode: 'HTML',
                reply_markup: menuKeyboard
              });
            } else if (text === "💳 To'lov holati") {
              const payments = await getKvJson('csh_payments', {});
              const d = new Date();
              const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
              const rec = payments[`${st.id}_${mk}`] || payments[`${st.id}__${mk}`] || (payments[st.id] && payments[st.id][mk]) || null;
              const isPaid = Boolean((rec && rec.paid) || st.paid);
              await tgApi('sendMessage', { chat_id: chatId, text: `💳 <b>To'lov holati (${mk})</b>\n👤 ${st.name}: ${isPaid ? "✅ To'langan" : "❗ To'lanmagan"}`, parse_mode: 'HTML', reply_markup: menuKeyboard });
            }
            continue;
          }

          const code = text.startsWith('/start') ? text.replace('/start', '').trim() : text;
          if (!code) {
            await tgApi('sendMessage', {
              chat_id: chatId,
              text: "👋 Assalomu alaykum! O'quvchi ID sini kiriting:",
              parse_mode: 'HTML'
            });
            continue;
          }
          const students = await getKvJson('csh_students', []);
          const st = students.find(s =>
            (s.id && String(s.id).toLowerCase() === code.toLowerCase()) ||
            (s.login && s.login.toLowerCase() === code.toLowerCase()) ||
            (s.code && String(s.code).toLowerCase() === code.toLowerCase())
          );
          if (!st) {
            await tgApi('sendMessage', { chat_id: chatId, text: "❌ Bunday kodli o'quvchi topilmadi. Qaytadan tekshirib yuboring." });
            continue;
          }
          const links = await getKvJson('csh_tg_links', {});
          Object.keys(links).forEach(k => {
            if (Array.isArray(links[k])) links[k] = links[k].filter(id => id !== chatId);
          });
          if (!Array.isArray(links[st.id])) links[st.id] = [];
          links[st.id].push(chatId);
          await setKvJson('csh_tg_links', links);
          const totalScore = Array.isArray(st.entries)
            ? st.entries.reduce((sum, e) => sum + (e.type === 'plus' ? Number(e.amount || 0) : -Number(e.amount || 0)), 0)
            : (st.score || 0);
          await tgApi('sendMessage', {
            chat_id: chatId,
            text: `✅ <b>${st.name}</b> muvaffaqiyatli ulandi!\n⭐ Joriy ball: <b>${totalScore}</b>\n\nQuyidagi tugmalar orqali istalgan payt ma'lumot olishingiz mumkin:`,
            parse_mode: 'HTML',
            reply_markup: menuKeyboard
          });
        }
      }
    } catch (e) {}
    setTimeout(poll, 1500);
  };
  poll();
  console.log('🤖 Telegram Ota-ona boti ishga tushdi!');
}

// Main route
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'cashier.html'));
});

// Catch all routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'cashier.html'));
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  startTelegramBot();
  startTelegramScheduler();
});
