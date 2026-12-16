// Netlify Function compatible con /api/* usando Netlify Blobs (si está disponible)
// Para usar en Netlify, instala @netlify/blobs en package.json cuando despliegues en Netlify.
import crypto from 'node:crypto';

const MAX_GUESTS = 19;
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

let memoryFallback = structuredClone(DEFAULT_STATE);

async function getStore() {
  try {
    const { getStore: getNetlifyStore } = await import('@netlify/blobs');
    return getNetlifyStore('cena-postventa-2026');
  } catch {
    return null;
  }
}

async function readState(store) {
  if (!store) return structuredClone(memoryFallback);
  const data = await store.get('state', { type: 'json' });
  return data ? { ...DEFAULT_STATE, ...data } : structuredClone(DEFAULT_STATE);
}

async function saveState(store, state) {
  if (!store) {
    memoryFallback = structuredClone(state);
    return;
  }
  await store.setJSON('state', state);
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
  if (!available.length) return null;
  return available[crypto.randomInt(0, available.length)];
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/\.netlify\/functions\/api/, '/api');
  const store = await getStore();

  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });

  if (req.method === 'GET' && path === '/api/state') {
    return json(200, await readState(store));
  }

  if (req.method === 'POST' && path === '/api/confirm') {
    const body = await req.json();
    const name = String(body.name || '').trim();
    const area = String(body.area || '').trim();
    const category = String(body.category || '').trim();
    const dish = String(body.dish || '').trim();
    const prep = String(body.prep || '').trim();
    const drinkPref = String(body.drinkPref || 'A elegir con el mesero').trim();
    const notes = String(body.notes || '').trim().slice(0, 200);
    const allowUpdate = Boolean(body.allowUpdate);

    if (!name || name.split(/\s+/).length < 2) {
      return json(400, { error: 'Por favor escribe tu nombre y apellido completos.' });
    }
    if (!dish || !prep) {
      return json(400, { error: 'Selecciona tu plato y preparación antes de confirmar.' });
    }

    const state = await readState(store);
    const norm = normalizeName(name);
    const existingIdx = state.confirmations.findIndex((c) => normalizeName(c.name) === norm);

    if (existingIdx !== -1) {
      const existing = state.confirmations[existingIdx];
      if (!allowUpdate) {
        return json(409, {
          code: 'DUPLICATE_NAME',
          existing,
          error: `Ya existe una confirmación para "${existing.name}" con el número de rifa #${String(existing.raffleNumber).padStart(2, '0')}.`,
        });
      }
      const updated = { ...existing, name, category, dish, prep, notes, updatedAt: new Date().toISOString() };
      state.confirmations[existingIdx] = updated;
      await saveState(store, state);
      return json(200, { confirmation: updated, state, updated: true });
    }

    if (state.confirmations.length >= MAX_GUESTS) {
      return json(409, { code: 'CAPACITY_FULL', error: 'Cupo completo: las 19 personas ya confirmaron.' });
    }

    const raffleNumber = drawUniqueRaffleNumber(state.confirmations);
    if (raffleNumber === null) {
      return json(409, { code: 'NO_NUMBERS', error: 'Todos los números de rifa (1 al 19) ya fueron asignados.' });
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
    await saveState(store, state);
    return json(201, { confirmation, state, updated: false });
  }

  if (req.method === 'PUT' && path === '/api/sides') {
    const body = await req.json();
    const state = await readState(store);
    state.groupSides = {
      guarnicion: String(body.guarnicion || state.groupSides.guarnicion).trim(),
      carbohidrato: String(body.carbohidrato || state.groupSides.carbohidrato).trim(),
      ensalada: String(body.ensalada || state.groupSides.ensalada).trim(),
    };
    await saveState(store, state);
    return json(200, { state });
  }

  if (req.method === 'POST' && path === '/api/raffle-winner') {
    const body = await req.json();
    const state = await readState(store);
    const raffleNumber = Number(body.raffleNumber);
    const guest = state.confirmations.find((c) => Number(c.raffleNumber) === raffleNumber);
    if (!guest) return json(404, { error: 'Número no asignado.' });
    const entry = {
      id: crypto.randomUUID(),
      raffleNumber,
      name: guest.name,
      prize: String(body.prize || 'Premio Sorpresa').trim(),
      drawnAt: new Date().toISOString(),
    };
    state.raffleWinners.push(entry);
    await saveState(store, state);
    return json(201, { winner: entry, state });
  }

  if (req.method === 'DELETE' && path.startsWith('/api/confirm/')) {
    const id = decodeURIComponent(path.slice('/api/confirm/'.length));
    const state = await readState(store);
    state.confirmations = state.confirmations.filter((c) => c.id !== id);
    await saveState(store, state);
    return json(200, { state });
  }

  if (req.method === 'POST' && path === '/api/reset') {
    const fresh = structuredClone(DEFAULT_STATE);
    await saveState(store, fresh);
    return json(200, { state: fresh });
  }

  return json(404, { error: 'Not found' });
};
