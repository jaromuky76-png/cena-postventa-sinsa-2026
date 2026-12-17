const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MAX_GUESTS = 19;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'confirmations.json');

// Persistencia opcional en PostgreSQL (Render Free DB vía DATABASE_URL)
const DATABASE_URL = process.env.DATABASE_URL || '';
// Persistencia opcional en Upstash Redis REST
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const UPSTASH_KEY = 'cena_postventa_sinsa_2026_state';

let pgPool = null;
let pgReadyPromise = null;

function getPgPool() {
  if (!DATABASE_URL) return null;
  if (!pgPool) {
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
    });
  }
  return pgPool;
}

async function ensurePgTable() {
  const pool = getPgPool();
  if (!pool) return null;
  if (!pgReadyPromise) {
    pgReadyPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS cena_state (
        id INTEGER PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }
  await pgReadyPromise;
  return pool;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const DEFAULT_STATE = {
  maxGuests: MAX_GUESTS,
  event: {
    title: 'Cena de Fin de Año · Postventa SINSA',
    date: '2026-12-18',
    time: '7:00 p. m.',
    venue: 'Parrilla Volcánica',
    packageName: 'Paquete Plus ($25 por persona)',
  },
  groupSides: {
    guarnicion: 'Papa Campesina',
    carbohidrato: 'Gallo Pinto',
    ensalada: 'Ensalada de Lechuga',
  },
  confirmations: [],
  raffleWinners: [],
};

// Mutex para garantizar asignación atómica de números del 1 al 19 sin repetición
let writeQueue = Promise.resolve();
function withLock(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

function hydrateState(parsed) {
  return {
    ...DEFAULT_STATE,
    ...(parsed || {}),
    groupSides: { ...DEFAULT_STATE.groupSides, ...(parsed?.groupSides || {}) },
    confirmations: Array.isArray(parsed?.confirmations) ? parsed.confirmations : [],
    raffleWinners: Array.isArray(parsed?.raffleWinners) ? parsed.raffleWinners : [],
  };
}

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(DEFAULT_STATE, null, 2), 'utf8');
  }
}

async function readState() {
  if (DATABASE_URL) {
    const pool = await ensurePgTable();
    const { rows } = await pool.query('SELECT payload FROM cena_state WHERE id = 1');
    if (rows.length > 0 && rows[0].payload) {
      return hydrateState(rows[0].payload);
    }
    return structuredClone(DEFAULT_STATE);
  }

  if (UPSTASH_URL && UPSTASH_TOKEN) {
    try {
      const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(UPSTASH_KEY)}`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
      });
      if (res.ok) {
        const json = await res.json();
        if (json && json.result) {
          return hydrateState(JSON.parse(json.result));
        }
        return structuredClone(DEFAULT_STATE);
      }
    } catch (err) {
      console.error('Error leyendo Upstash:', err.message);
    }
  }

  ensureDataFile();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return hydrateState(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

async function saveState(state) {
  if (DATABASE_URL) {
    const pool = await ensurePgTable();
    await pool.query(
      `INSERT INTO cena_state (id, payload, updated_at)
       VALUES (1, $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [JSON.stringify(state)]
    );
    return;
  }

  if (UPSTASH_URL && UPSTASH_TOKEN) {
    const res = await fetch(`${UPSTASH_URL}/set/${encodeURIComponent(UPSTASH_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(JSON.stringify(state)),
    });
    if (!res.ok) {
      throw new Error('No se pudo guardar en Upstash Redis.');
    }
    return;
  }

  ensureDataFile();
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

function normalizeName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function drawUniqueRaffleNumber(confirmations) {
  const used = new Set(confirmations.map((c) => Number(c.raffleNumber)));
  const available = [];
  for (let n = 1; n <= MAX_GUESTS; n++) {
    if (!used.has(n)) available.push(n);
  }
  if (available.length === 0) return null;
  const idx = crypto.randomInt(0, available.length);
  return available[idx];
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) {
        reject(new Error('Payload demasiado grande.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && (pathname === '/api/state' || pathname === '/api/health')) {
    const state = await readState();
    return sendJson(res, 200, state);
  }

  if (req.method === 'POST' && pathname === '/api/confirm') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const category = String(body.category || '').trim();
    const dish = String(body.dish || '').trim();
    const prep = String(body.prep || '').trim();
    const notes = String(body.notes || '').trim().slice(0, 200);
    const allowUpdate = Boolean(body.allowUpdate);

    if (!name || name.split(/\s+/).length < 2) {
      return sendJson(res, 400, { error: 'Por favor escribe tu nombre y apellido completos.' });
    }
    if (!dish || !prep) {
      return sendJson(res, 400, { error: 'Selecciona tu plato y preparación antes de confirmar.' });
    }

    return withLock(async () => {
      const state = await readState();
      const norm = normalizeName(name);
      const existingIdx = state.confirmations.findIndex((c) => normalizeName(c.name) === norm);

      if (existingIdx !== -1) {
        const existing = state.confirmations[existingIdx];
        if (!allowUpdate) {
          return sendJson(res, 409, {
            code: 'DUPLICATE_NAME',
            existing,
            error: `Ya existe una confirmación para "${existing.name}" con el número de rifa #${String(existing.raffleNumber).padStart(2, '0')}.`,
          });
        }
        const updated = {
          ...existing,
          name,
          category,
          dish,
          prep,
          notes,
          updatedAt: new Date().toISOString(),
        };
        state.confirmations[existingIdx] = updated;
        await saveState(state);
        return sendJson(res, 200, { confirmation: updated, state, updated: true });
      }

      if (state.confirmations.length >= MAX_GUESTS) {
        return sendJson(res, 409, {
          code: 'CAPACITY_FULL',
          error: 'Cupo completo: las 19 personas invitadas ya confirmaron su asistencia y plato.',
        });
      }

      const raffleNumber = drawUniqueRaffleNumber(state.confirmations);
      if (raffleNumber === null) {
        return sendJson(res, 409, {
          code: 'NO_NUMBERS',
          error: 'Todos los números de rifa (1 al 19) ya fueron asignados.',
        });
      }

      const confirmation = {
        id: crypto.randomUUID(),
        name,
        category,
        dish,
        prep,
        notes,
        raffleNumber,
        confirmedAt: new Date().toISOString(),
      };

      state.confirmations.push(confirmation);
      await saveState(state);
      return sendJson(res, 201, { confirmation, state, updated: false });
    });
  }

  if (req.method === 'PUT' && pathname === '/api/sides') {
    const body = await readJsonBody(req);
    return withLock(async () => {
      const state = await readState();
      state.groupSides = {
        guarnicion: String(body.guarnicion || state.groupSides.guarnicion).trim(),
        carbohidrato: String(body.carbohidrato || state.groupSides.carbohidrato).trim(),
        ensalada: String(body.ensalada || state.groupSides.ensalada).trim(),
      };
      await saveState(state);
      return sendJson(res, 200, { state });
    });
  }

  if (req.method === 'POST' && pathname === '/api/raffle-winner') {
    const body = await readJsonBody(req);
    return withLock(async () => {
      const state = await readState();
      const raffleNumber = Number(body.raffleNumber);
      const guest = state.confirmations.find((c) => Number(c.raffleNumber) === raffleNumber);
      if (!guest) return sendJson(res, 404, { error: 'Número no asignado.' });
      const entry = {
        id: crypto.randomUUID(),
        raffleNumber,
        name: guest.name,
        prize: String(body.prize || 'Premio Sorpresa').trim(),
        drawnAt: new Date().toISOString(),
      };
      state.raffleWinners.push(entry);
      await saveState(state);
      return sendJson(res, 201, { winner: entry, state });
    });
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/confirm/')) {
    const id = decodeURIComponent(pathname.slice('/api/confirm/'.length));
    return withLock(async () => {
      const state = await readState();
      const before = state.confirmations.length;
      state.confirmations = state.confirmations.filter((c) => c.id !== id);
      if (state.confirmations.length === before) {
        return sendJson(res, 404, { error: 'Registro no encontrado.' });
      }
      await saveState(state);
      return sendJson(res, 200, { state });
    });
  }

  if (req.method === 'POST' && pathname === '/api/reset') {
    return withLock(async () => {
      const fresh = structuredClone(DEFAULT_STATE);
      await saveState(fresh);
      return sendJson(res, 200, { state: fresh });
    });
  }

  return sendJson(res, 404, { error: 'Ruta de API no encontrada.' });
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url.pathname);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message || 'Error interno del servidor.' });
  }
});

if (!DATABASE_URL && !UPSTASH_URL) ensureDataFile();
server.listen(PORT, HOST, () => {
  console.log(`Cena Postventa SINSA 2026 disponible en http://localhost:${PORT}`);
});
