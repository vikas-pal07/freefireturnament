const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// ensure uploads folder exists
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// --- CHANGED: DB initialization with graceful fallback and diagnostics ---
let db = null;
let usingSqlite = false;
let dbFile = path.join(uploadsDir, 'registrations.db');

try {
  const sqlite3 = require('sqlite3').verbose();
  db = new sqlite3.Database(dbFile, (err) => {
    if (err) {
      console.error('SQLite open error:', err);
      db = null;
    } else {
      usingSqlite = true;
      console.log('SQLite DB opened at', dbFile);
      db.serialize(() => {
        db.run(
          `CREATE TABLE IF NOT EXISTS registrations (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            uid TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT NOT NULL,
            tournament TEXT NOT NULL,
            createdAt TEXT NOT NULL
          )`,
          (err) => {
            if (err) console.error('Failed to create registrations table:', err);
          }
        );

        // ADD: tournaments table
        db.run(
          `CREATE TABLE IF NOT EXISTS tournaments (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            type TEXT,
            entry TEXT,
            prize TEXT,
            date TEXT,
            slots INTEGER,
            description TEXT,
            rules TEXT,
            contact TEXT,
            createdAt TEXT NOT NULL
          )`,
          (err) => {
            if (err) console.error('Failed to create tournaments table:', err);
          }
        );
      });
    }
  });
} catch (err) {
  console.warn('sqlite3 module not available, falling back to JSON file storage. Install sqlite3 for DB support. Error:', err && err.message);
  db = null;
  usingSqlite = false;
  // fallback JSON file path for registrations
  dbFile = path.join(uploadsDir, 'registrations.json');
  // ADD: separate tournaments fallback file
  var tournamentsFile = path.join(uploadsDir, 'tournaments.json');
}
// if sqlite opened successfully, set tournamentsFile to null (we will use DB)
if (usingSqlite) {
  var tournamentsFile = null;
}

// --- END CHANGED ---

// --- ADD: simple CORS + request logging middleware ---
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
// --- END ADD ---

// enable JSON body parsing
app.use(express.json());

// Serve frontend and admin static files
app.use('/', express.static(path.join(__dirname, '..', 'frontend')));
app.use('/admin', express.static(path.join(__dirname, '..', 'admin')));

// Serve uploads
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Basic API health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', usingSqlite });
});

// --- ADD: DB info endpoint for debugging ---
app.get('/api/db-info', (req, res) => {
  if (usingSqlite && db) {
    db.get('SELECT COUNT(1) as count FROM registrations', (err, row) => {
      if (err) {
        console.error('db-info error:', err);
        return res.status(500).json({ success: false, error: 'DB error' });
      }
      return res.json({ success: true, usingSqlite: true, dbPath: dbFile, count: row ? row.count : 0 });
    });
  } else {
    // JSON fallback
    try {
      if (!fs.existsSync(dbFile)) return res.json({ success: true, usingSqlite: false, dbPath: dbFile, count: 0 });
      const raw = fs.readFileSync(dbFile, 'utf8') || '[]';
      const arr = JSON.parse(raw);
      return res.json({ success: true, usingSqlite: false, dbPath: dbFile, count: Array.isArray(arr) ? arr.length : 0 });
    } catch (err) {
      console.error('db-info fallback error:', err);
      return res.status(500).json({ success: false, error: 'File read error' });
    }
  }
});
// --- END ADD ---

// --- UPDATED: registrations listing (keeps previous behavior) ---
app.get('/api/registrations', (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 1000;
  const offset = parseInt(req.query.offset, 10) || 0;

  if (usingSqlite && db) {
    db.all(
      `SELECT id, name, uid, email, phone, tournament, createdAt
       FROM registrations
       ORDER BY createdAt DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
      (err, rows) => {
        if (err) {
          console.error('Failed to fetch registrations:', err);
          return res.status(500).json({ success: false, error: 'Server error fetching registrations' });
        }
        return res.json({ success: true, data: rows || [] });
      }
    );
  } else {
    // fallback to JSON file
    try {
      if (!fs.existsSync(dbFile)) {
        return res.json({ success: true, data: [] });
      }
      const raw = fs.readFileSync(dbFile, 'utf8') || '[]';
      const records = JSON.parse(raw);
      const sliced = (Array.isArray(records) ? records : []).slice(offset, offset + limit);
      return res.json({ success: true, data: sliced });
    } catch (err) {
      console.error('Failed to read registrations file:', err);
      return res.status(500).json({ success: false, error: 'Server error fetching registrations' });
    }
  }
});
// --- END UPDATED ---

// Save registrations to SQLite DB (or JSON fallback)
app.post('/api/register', (req, res) => {
  const { name, uid, email, phone, tournament } = req.body || {};

  console.log('Register payload:', req.body);

  // basic validation
  if (!name || !uid || !email || !phone || !tournament) {
    return res.status(400).json({ success: false, error: 'Missing required fields' });
  }

  const id = Date.now().toString(36) + Math.random().toString(36).slice(2,8);
  const createdAt = new Date().toISOString();

  if (usingSqlite && db) {
    // use db.run with placeholders
    db.run(
      `INSERT INTO registrations (id, name, uid, email, phone, tournament, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, name, uid, email, phone, tournament, createdAt],
      function (err) {
        if (err) {
          console.error('Failed to insert registration into SQLite:', err);
          return res.status(500).json({ success: false, error: 'Server error saving registration' });
        }
        console.log('Registration saved to SQLite with id:', id);
        return res.json({ success: true, id });
      }
    );
  } else {
    // fallback to JSON file
    const registrationsFile = dbFile; // set to registrations.json above
    let records = [];
    try {
      if (fs.existsSync(registrationsFile)) {
        const raw = fs.readFileSync(registrationsFile, 'utf8') || '[]';
        records = JSON.parse(raw);
        if (!Array.isArray(records)) records = [];
      }
    } catch (err) {
      console.error('Failed to read fallback registrations file:', err);
      return res.status(500).json({ success: false, error: 'Server error reading registrations' });
    }

    const record = { id, name: String(name), uid: String(uid), email: String(email), phone: String(phone), tournament: String(tournament), createdAt };
    records.push(record);

    try {
      fs.writeFileSync(registrationsFile, JSON.stringify(records, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to write fallback registrations file:', err);
      return res.status(500).json({ success: false, error: 'Server error writing registrations' });
    }

    console.log('Registration saved to JSON fallback with id:', id);
    return res.json({ success: true, id });
  }
});

// --- ADD: GET /api/tournaments ---
app.get('/api/tournaments', (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 1000;
  const offset = parseInt(req.query.offset, 10) || 0;

  if (usingSqlite && db) {
    db.all(
      `SELECT id, title, type, entry, prize, date, slots, description, rules, contact, createdAt
       FROM tournaments
       ORDER BY createdAt DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
      (err, rows) => {
        if (err) {
          console.error('Failed to fetch tournaments:', err);
          return res.status(500).json({ success: false, error: 'Server error fetching tournaments' });
        }
        // parse rules JSON string if present
        const parsed = (rows || []).map(r => {
          try { r.rules = r.rules ? JSON.parse(r.rules) : []; } catch(e) { /* keep raw */ }
          return r;
        });
        return res.json({ success: true, data: parsed });
      }
    );
  } else {
    // fallback to JSON file
    try {
      if (!tournamentsFile || !fs.existsSync(tournamentsFile)) {
        return res.json({ success: true, data: [] });
      }
      const raw = fs.readFileSync(tournamentsFile, 'utf8') || '[]';
      const records = JSON.parse(raw);
      const sliced = (Array.isArray(records) ? records : []).slice(offset, offset + limit);
      return res.json({ success: true, data: sliced });
    } catch (err) {
      console.error('Failed to read tournaments file:', err);
      return res.status(500).json({ success: false, error: 'Server error fetching tournaments' });
    }
  }
});
// --- END ADD ---

// --- ADD: POST /api/tournaments ---
app.post('/api/tournaments', (req, res) => {
  const { title, type, entry, prize, date, slots, description, rules, contact } = req.body || {};

  if (!title) {
    return res.status(400).json({ success: false, error: 'Missing required field: title' });
  }

  const id = Date.now().toString(36) + Math.random().toString(36).slice(2,8);
  const createdAt = new Date().toISOString();
  const rulesSerialized = Array.isArray(rules) ? JSON.stringify(rules) : (typeof rules === 'string' ? JSON.stringify(rules.split(',').map(s=>s.trim()).filter(Boolean)) : JSON.stringify([]));
  const slotsInt = slots ? parseInt(slots, 10) || 0 : 0;

  if (usingSqlite && db) {
    db.run(
      `INSERT INTO tournaments (id, title, type, entry, prize, date, slots, description, rules, contact, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, title, type || '', entry || '', prize || '', date || '', slotsInt, description || '', rulesSerialized, contact || '', createdAt],
      function(err) {
        if (err) {
          console.error('Failed to insert tournament into SQLite:', err);
          return res.status(500).json({ success: false, error: 'Server error saving tournament' });
        }
        console.log('Tournament saved to SQLite with id:', id);
        return res.json({ success: true, id });
      }
    );
  } else {
    // fallback to JSON file
    const file = tournamentsFile || path.join(uploadsDir, 'tournaments.json');
    let records = [];
    try {
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8') || '[]';
        records = JSON.parse(raw);
        if (!Array.isArray(records)) records = [];
      }
    } catch (err) {
      console.error('Failed to read tournaments fallback file:', err);
      return res.status(500).json({ success: false, error: 'Server error reading tournaments' });
    }

    const record = { id, title, type: type||'', entry: entry||'', prize: prize||'', date: date||'', slots: slotsInt, description: description||'', rules: JSON.parse(rulesSerialized), contact: contact||'', createdAt };
    records.push(record);

    try {
      fs.writeFileSync(file, JSON.stringify(records, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to write tournaments fallback file:', err);
      return res.status(500).json({ success: false, error: 'Server error writing tournaments' });
    }

    console.log('Tournament saved to JSON fallback with id:', id);
    return res.json({ success: true, id });
  }
});
// --- END ADD ---

// Graceful DB close on exit
process.on('SIGINT', () => {
  if (db && usingSqlite) {
    db.close(() => {
      console.log('SQLite DB closed');
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
