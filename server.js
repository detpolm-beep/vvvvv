// Express server with PostgreSQL
const express = require('express');
const path = require('path');
const { Pool } = require('pg');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const crypto = require('crypto');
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

// Profile images -> Railway bucket (S3-compatible)
const s3 = process.env.S3_BUCKET ? new S3Client({
  region: process.env.S3_REGION || 'auto',
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: false,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
  }
}) : null;
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// POST /api/avatar  (raw image body, Content-Type: image/jpeg|png|webp) -> { url }
app.post('/api/avatar',
  express.raw({ type: Object.keys(IMG_TYPES), limit: '5mb' }),
  async (req, res) => {
    if (!s3) return res.status(503).json({ error: 'Storage not configured' });
    const ext = IMG_TYPES[req.headers['content-type']];
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: 'Send a jpg, png or webp image (max 5MB)' });
    }
    try {
      const key = `avatars/${crypto.randomUUID()}.${ext}`;
      await s3.send(new PutObjectCommand({
        Bucket: process.env.S3_BUCKET, Key: key,
        Body: req.body, ContentType: req.headers['content-type']
      }));
      res.json({ url: `/api/avatar/${key.split('/')[1]}` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

// GET /api/avatar/:file -> streams the image from the bucket
app.get('/api/avatar/:file', async (req, res) => {
  if (!s3 || !/^[\w-]+\.(jpg|png|webp)$/.test(req.params.file)) return res.sendStatus(404);
  try {
    const obj = await s3.send(new GetObjectCommand({
      Bucket: process.env.S3_BUCKET, Key: `avatars/${req.params.file}`
    }));
    res.set('Content-Type', obj.ContentType);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    obj.Body.pipe(res);
  } catch (err) {
    res.sendStatus(404);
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
});
