(() => {
  const MAX_GUESTS = 19;
  const LOCAL_KEY = 'cena_postventa_sinsa_2026_v3';
  const SESSION_UNLOCK_KEY = 'cena_postventa_org_unlocked';
  const DATA = window.MENU_DATA;
  const CFG = window.APP_CONFIG || {};
  const ORGANIZER_PIN = String(CFG.organizerPin || '2026');

  const $ = (id) => document.getElementById(id);

  const DEFAULT_LOCAL_STATE = {
    maxGuests: MAX_GUESTS,
    groupSides: {
      guarnicion: 'Papa Campesina',
      carbohidrato: 'Gallo Pinto',
      ensalada: 'Ensalada de Lechuga',
    },
    confirmations: [],
    raffleWinners: [],
  };

  let appState = structuredClone(DEFAULT_LOCAL_STATE);
  let storageMode = 'checking'; // 'server' | 'remote' | 'local'
  let selectedDish = null; // { category, dish, prep }
  let activeFilter = 'all';
  let isSpinningRaffle = false;

  // =========================================================================
  // Storage & API Layer
  // =========================================================================
  function normalizeName(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ');
  }

  function secureRandomInt(maxExclusive) {
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return arr[0] % maxExclusive;
    }
    return Math.floor(Math.random() * maxExclusive);
  }

  function drawUniqueLocalNumber(confirmations) {
    const used = new Set(confirmations.map((c) => Number(c.raffleNumber)));
    const available = [];
    for (let n = 1; n <= MAX_GUESTS; n++) {
      if (!used.has(n)) available.push(n);
    }
    if (!available.length) return null;
    return available[secureRandomInt(available.length)];
  }

  function readLocalState() {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return structuredClone(DEFAULT_LOCAL_STATE);
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_LOCAL_STATE,
        ...parsed,
        groupSides: { ...DEFAULT_LOCAL_STATE.groupSides, ...(parsed.groupSides || {}) },
        confirmations: Array.isArray(parsed.confirmations) ? parsed.confirmations : [],
        raffleWinners: Array.isArray(parsed.raffleWinners) ? parsed.raffleWinners : [],
      };
    } catch {
      return structuredClone(DEFAULT_LOCAL_STATE);
    }
  }

  function saveLocalState(nextState) {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(nextState));
  }

  async function fetchWithTimeout(url, options = {}, ms = 4000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fetch(url, { cache: 'no-store', ...options, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadInitialState() {
    if (CFG.remoteEndpoint) {
      try {
        const res = await fetchWithTimeout(CFG.remoteEndpoint);
        if (res.ok) {
          appState = await res.json();
          storageMode = 'remote';
          renderAll();
          return;
        }
      } catch {
        // Fallback below
      }
    }

    if (location.protocol.startsWith('http')) {
      try {
        const res = await fetchWithTimeout('/api/state');
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.confirmations)) {
            appState = data;
            storageMode = 'server';
            renderAll();
            return;
          }
        }
      } catch {
        // Fallback to localStorage
      }
    }

    appState = readLocalState();
    storageMode = 'local';
    renderAll();
  }

  async function apiConfirm(payload) {
    if (storageMode === 'server') {
      const res = await fetch('/api/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        const err = new Error(data.error || 'No se pudo confirmar.');
        err.code = data.code;
        err.existing = data.existing;
        throw err;
      }
      appState = data.state;
      return data;
    }

    const current = readLocalState();
    const norm = normalizeName(payload.name);
    const existingIdx = current.confirmations.findIndex((c) => normalizeName(c.name) === norm);

    if (existingIdx !== -1) {
      const existing = current.confirmations[existingIdx];
      if (!payload.allowUpdate) {
        const err = new Error(
          `Ya existe una confirmación para "${existing.name}" con el número de rifa #${String(existing.raffleNumber).padStart(2, '0')}.`
        );
        err.code = 'DUPLICATE_NAME';
        err.existing = existing;
        throw err;
      }
      const updated = {
        ...existing,
        ...payload,
        updatedAt: new Date().toISOString(),
      };
      current.confirmations[existingIdx] = updated;
      saveLocalState(current);
      appState = current;
      return { confirmation: updated, state: current, updated: true };
    }

    if (current.confirmations.length >= MAX_GUESTS) {
      const err = new Error('Cupo completo: las 19 personas invitadas ya confirmaron.');
      err.code = 'CAPACITY_FULL';
      throw err;
    }

    const raffleNumber = drawUniqueLocalNumber(current.confirmations);
    if (raffleNumber === null) {
      const err = new Error('Todos los números de rifa (1 al 19) ya fueron asignados.');
      err.code = 'NO_NUMBERS';
      throw err;
    }

    const confirmation = {
      id: (window.crypto?.randomUUID && window.crypto.randomUUID()) || `g-${Date.now()}-${Math.random()}`,
      name: payload.name,
      category: payload.category,
      dish: payload.dish,
      prep: payload.prep,
      notes: payload.notes,
      raffleNumber,
      confirmedAt: new Date().toISOString(),
    };
    current.confirmations.push(confirmation);
    saveLocalState(current);
    appState = current;
    return { confirmation, state: current, updated: false };
  }

  async function apiSaveSides(groupSides) {
    if (storageMode === 'server') {
      const res = await fetch('/api/sides', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(groupSides),
      });
      const data = await res.json();
      if (res.ok) appState = data.state;
      return;
    }
    const current = readLocalState();
    current.groupSides = groupSides;
    saveLocalState(current);
    appState = current;
  }

  async function apiDeleteConfirmation(id) {
    if (storageMode === 'server') {
      const res = await fetch(`/api/confirm/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) appState = data.state;
      return;
    }
    const current = readLocalState();
    current.confirmations = current.confirmations.filter((c) => c.id !== id);
    saveLocalState(current);
    appState = current;
  }

  async function apiRecordWinner(raffleNumber, prize) {
    if (storageMode === 'server') {
      const res = await fetch('/api/raffle-winner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raffleNumber, prize }),
      });
      const data = await res.json();
      if (res.ok) appState = data.state;
      return;
    }
    const current = readLocalState();
    const guest = current.confirmations.find((c) => Number(c.raffleNumber) === Number(raffleNumber));
    if (!guest) return;
    current.raffleWinners.push({
      id: `w-${Date.now()}`,
      raffleNumber: Number(raffleNumber),
      name: guest.name,
      prize: prize || 'Premio Sorpresa',
      drawnAt: new Date().toISOString(),
    });
    saveLocalState(current);
    appState = current;
  }

  async function apiResetAll() {
    if (storageMode === 'server') {
      const res = await fetch('/api/reset', { method: 'POST' });
      const data = await res.json();
      if (res.ok) appState = data.state;
      return;
    }
    const fresh = structuredClone(DEFAULT_LOCAL_STATE);
    saveLocalState(fresh);
    appState = fresh;
  }

  // =========================================================================
  // Menu Rendering & Selection
  // =========================================================================
  function renderMenu() {
    const container = $('menuContainer');
    container.innerHTML = '';

    DATA.categories
      .filter((cat) => activeFilter === 'all' || cat.id === activeFilter)
      .forEach((cat) => {
        const groupEl = document.createElement('div');
        groupEl.className = 'menu-group';

        groupEl.innerHTML = `
          <div class="menu-group-head">
            <div>
              <h3>${cat.title}</h3>
              <p>${cat.subtitle}</p>
            </div>
            <span class="dish-tag">${cat.badge}</span>
          </div>
          <div class="dish-grid"></div>
        `;

        const grid = groupEl.querySelector('.dish-grid');
        cat.items.forEach((item) => {
          const isCardSelected = selectedDish && selectedDish.dish === item.name;
          const card = document.createElement('article');
          card.className = `dish-card${isCardSelected ? ' is-selected' : ''}`;

          const pillsHtml = item.preps
            .map((prep) => {
              const active = isCardSelected && selectedDish.prep === prep ? ' active' : '';
              return `<button type="button" class="prep-pill${active}" data-dish="${item.name}" data-prep="${prep}" data-cat="${cat.title}">${prep}</button>`;
            })
            .join('');

          card.innerHTML = `
            <div class="dish-top">
              <h4 class="dish-title">${item.name}</h4>
              <span class="dish-tag">${isCardSelected ? '✓ Elegido' : item.tag}</span>
            </div>
            <p class="dish-desc">${item.description}</p>
            <span class="prep-label">${cat.prepLabel}:</span>
            <div class="prep-pills">${pillsHtml}</div>
          `;

          card.querySelectorAll('.prep-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
              selectDish({
                category: btn.dataset.cat,
                dish: btn.dataset.dish,
                prep: btn.dataset.prep,
              });
            });
          });

          grid.appendChild(card);
        });

        container.appendChild(groupEl);
      });
  }

  function selectDish(choice) {
    selectedDish = choice;
    renderMenu();
    const label = `${choice.dish} · ${choice.prep}`;
    $('previewDishText').textContent = label;
    $('previewLink').textContent = 'Cambiar plato ↑';
    $('dockDishText').textContent = label;
    $('stickyDock').classList.remove('hidden');
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.filter;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-selected', String(b === btn));
      });
      renderMenu();
    });
  });

  // =========================================================================
  // UI Renderers (Counts, Sides, Private Raffle Board, Organizer Table)
  // =========================================================================
  function renderSides() {
    const s = appState.groupSides || {};
    $('sidesDisplayList').innerHTML = `
      <li><span>Guarnición</span><strong>${s.guarnicion || 'Por definir'}</strong></li>
      <li><span>Carbohidrato</span><strong>${s.carbohidrato || 'Por definir'}</strong></li>
      <li><span>Ensalada</span><strong>${s.ensalada || 'Por definir'}</strong></li>
    `;

    $('adminGuarnicion').value = s.guarnicion || 'Papa Campesina';
    $('adminCarbohidrato').value = s.carbohidrato || 'Gallo Pinto';
    $('adminEnsalada').value = s.ensalada || 'Ensalada de Lechuga';
  }

  function renderRaffleBoard(highlightWinNum = null) {
    const grid = $('raffleGrid');
    const byNum = new Map();
    appState.confirmations.forEach((c) => byNum.set(Number(c.raffleNumber), c));
    const winnerSet = new Set((appState.raffleWinners || []).map((w) => Number(w.raffleNumber)));

    grid.innerHTML = '';
    for (let n = 1; n <= MAX_GUESTS; n++) {
      const guest = byNum.get(n);
      const isWin = highlightWinNum === n || winnerSet.has(n);
      const slot = document.createElement('div');
      slot.className = `raffle-slot${guest ? ' is-taken' : ''}${isWin ? ' is-winner' : ''}`;
      slot.dataset.num = String(n);

      const shortName = guest ? guest.name.split(' ').slice(0, 2).join(' ') : '';

      slot.innerHTML = `
        <span class="slot-num">#${String(n).padStart(2, '0')}</span>
        ${
          guest
            ? `<span class="slot-owner" title="${escapeHtml(guest.name)} · ${escapeHtml(guest.dish)}">${escapeHtml(shortName)}</span>`
            : `<span class="slot-empty">Disponible</span>`
        }
      `;
      grid.appendChild(slot);
    }

    const total = appState.confirmations.length;
    $('drawEligibleBadge').textContent = `${total} de 19 listos`;
    renderWinnersLog();
  }

  function renderWinnersLog() {
    const log = $('winnersLog');
    const winners = appState.raffleWinners || [];
    if (!winners.length) {
      log.innerHTML = '';
      return;
    }
    log.innerHTML = winners
      .slice()
      .reverse()
      .map(
        (w) => `
        <div class="winner-chip">
          <span><strong>#${String(w.raffleNumber).padStart(2, '0')} · ${escapeHtml(w.name)}</strong></span>
          <span>🏆 ${escapeHtml(w.prize)}</span>
        </div>
      `
      )
      .join('');
  }

  function renderOrganizerTable() {
    const confirmations = [...appState.confirmations].sort(
      (a, b) => Number(a.raffleNumber) - Number(b.raffleNumber)
    );
    $('adminCount').textContent = String(confirmations.length);

    const banner = $('syncBanner');
    banner.classList.toggle('is-local', storageMode === 'local');
    if (storageMode === 'server' || storageMode === 'remote') {
      $('syncStatusText').textContent =
        'Conectado en modo compartido: las 19 personas comparten la lista y los números sin repetición.';
    } else {
      $('syncStatusText').textContent =
        'Modo local del navegador: ideal para pruebas inmediatas. Para uso multi-teléfono, inicia `node server.js` o despliega en Netlify.';
    }

    const counts = new Map();
    confirmations.forEach((c) => {
      const k = `${c.dish} (${c.prep})`;
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    $('dishSummaryPills').innerHTML = [...counts.entries()]
      .map(([k, qty]) => `<span class="summary-pill">${qty}× ${escapeHtml(k)}</span>`)
      .join('');

    const tbody = $('rosterTableBody');
    if (!confirmations.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-row">Aún no hay personas confirmadas.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    confirmations.forEach((c) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><span class="raffle-badge-cell">#${String(c.raffleNumber).padStart(2, '0')}</span></td>
        <td><strong>${escapeHtml(c.name)}</strong></td>
        <td>${escapeHtml(c.dish)}<br><small style="color:#c2b6a6">${escapeHtml(c.prep)}</small></td>
        <td>${c.notes ? escapeHtml(c.notes) : '<span style="color:#8f8476">Ninguna</span>'}</td>
        <td><button type="button" class="btn-delete-row" data-id="${c.id}">Quitar</button></td>
      `;
      tr.querySelector('.btn-delete-row').addEventListener('click', async () => {
        if (!confirm(`¿Eliminar el registro de ${c.name} (número #${String(c.raffleNumber).padStart(2, '0')})? El número volverá a estar disponible.`)) {
          return;
        }
        await apiDeleteConfirmation(c.id);
        renderAll();
      });
      tbody.appendChild(tr);
    });
  }

  function renderAll() {
    const count = appState.confirmations.length;
    $('confirmedCount').textContent = String(count);
    $('availableNumbersCount').textContent = String(Math.max(0, MAX_GUESTS - count));
    renderSides();
    renderRaffleBoard();
    renderOrganizerTable();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================================
  // Confirmation & Animated Guest Surprise Reveal
  // =========================================================================
  function showFeedback(msg, isSuccess = false) {
    const el = $('formFeedback');
    el.textContent = msg;
    el.classList.toggle('is-success', isSuccess);
  }

  function populateTicketPass(confirmation) {
    $('ticketIdle').classList.add('hidden');
    $('ticketActive').classList.remove('hidden');
    $('ticketGuestName').textContent = confirmation.name;
    $('ticketDishText').textContent = `${confirmation.dish} · ${confirmation.prep}`;
    $('ticketNumberDisplay').textContent = String(confirmation.raffleNumber).padStart(2, '0');
    $('goldenTicket').classList.add('is-locked');
  }

  function launchSurpriseReveal(confirmation) {
    populateTicketPass(confirmation);

    const modal = $('surpriseModal');
    const orb = $('surpriseOrb');
    const numSpan = $('surpriseNumber');
    const sub = $('surpriseSub');

    $('surpriseGuestName').textContent = confirmation.name;
    $('surpriseDishInfo').textContent = `${confirmation.dish} · ${confirmation.prep}`;
    sub.textContent = 'Asignando tu número personal para la rifa de fin de año...';

    modal.classList.remove('hidden');
    const finalStr = String(confirmation.raffleNumber).padStart(2, '0');

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      numSpan.textContent = finalStr;
      orb.classList.remove('is-rolling');
      orb.classList.add('is-locked');
      sub.textContent = '¡Tu número exclusivo ha sido asignado!';
      return;
    }

    orb.classList.remove('is-locked');
    orb.classList.add('is-rolling');

    let ticks = 0;
    const totalTicks = 22;
    const timer = setInterval(() => {
      ticks++;
      numSpan.textContent = String(1 + secureRandomInt(MAX_GUESTS)).padStart(2, '0');
      playTickSound(420 + ticks * 24);
      if (ticks >= totalTicks) {
        clearInterval(timer);
        numSpan.textContent = finalStr;
        orb.classList.remove('is-rolling');
        orb.classList.add('is-locked');
        sub.textContent = '¡Sorpresa revelada! Este es tu número oficial para la rifa:';
        playFanfare();
        launchConfetti();
      }
    }, 65);
  }

  $('closeSurpriseBtn').addEventListener('click', () => {
    $('surpriseModal').classList.add('hidden');
  });

  async function submitConfirmation(allowUpdate = false) {
    showFeedback('');
    $('confirmUpdateBtn').classList.add('hidden');

    if (!selectedDish) {
      showFeedback('Primero selecciona un plato y su preparación en La Carta.');
      document.getElementById('carta').scrollIntoView({ behavior: 'smooth' });
      return;
    }

    const name = $('guestName').value.trim();
    const notes = $('guestNotes').value.trim();

    if (name.split(/\s+/).filter(Boolean).length < 2) {
      showFeedback('Por favor escribe tu nombre y apellido completos.');
      $('guestName').focus();
      return;
    }

    const btn = $('submitBtn');
    btn.disabled = true;

    try {
      const result = await apiConfirm({
        name,
        category: selectedDish.category,
        dish: selectedDish.dish,
        prep: selectedDish.prep,
        notes,
        allowUpdate,
      });

      renderAll();

      if (result.updated) {
        populateTicketPass(result.confirmation);
        launchConfetti();
        showFeedback(
          `¡Listo, ${result.confirmation.name}! Tu plato fue actualizado y mantienes tu número #${String(result.confirmation.raffleNumber).padStart(2, '0')}.`,
          true
        );
      } else {
        launchSurpriseReveal(result.confirmation);
        showFeedback(
          `¡Confirmado, ${result.confirmation.name}! Tu número asignado es el #${String(result.confirmation.raffleNumber).padStart(2, '0')}.`,
          true
        );
      }
    } catch (err) {
      showFeedback(err.message);
      if (err.code === 'DUPLICATE_NAME' && err.existing) {
        $('confirmUpdateBtn').classList.remove('hidden');
        populateTicketPass(err.existing);
      }
    } finally {
      btn.disabled = false;
    }
  }

  $('confirmForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitConfirmation(false);
  });

  $('confirmUpdateBtn').addEventListener('click', () => {
    submitConfirmation(true);
  });

  $('printTicketBtn').addEventListener('click', () => window.print());

  $('newGuestBtn').addEventListener('click', () => {
    $('confirmForm').reset();
    $('confirmUpdateBtn').classList.add('hidden');
    showFeedback('');
    $('ticketActive').classList.add('hidden');
    $('ticketIdle').classList.remove('hidden');
    $('guestName').focus();
  });

  // =========================================================================
  // Passcode Gate & Organizer Modal (Private Raffle + Excel)
  // =========================================================================
  function isUnlocked() {
    return sessionStorage.getItem(SESSION_UNLOCK_KEY) === '1';
  }

  function requestOrganizerAccess() {
    if (isUnlocked()) {
      openOrganizer();
      return;
    }
    $('pinFeedback').textContent = '';
    $('pinInput').value = '';
    $('pinModal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setTimeout(() => $('pinInput').focus(), 60);
  }

  $('pinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const entered = $('pinInput').value.trim();
    if (entered !== ORGANIZER_PIN) {
      $('pinFeedback').textContent = 'Clave incorrecta. Intenta nuevamente.';
      $('pinInput').select();
      return;
    }
    sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
    $('pinModal').classList.add('hidden');
    openOrganizer();
  });

  $('closePinBtn').addEventListener('click', () => {
    $('pinModal').classList.add('hidden');
    document.body.style.overflow = '';
  });

  function openOrganizer() {
    renderOrganizerTable();
    renderRaffleBoard();
    $('organizerModal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeOrganizer() {
    $('organizerModal').classList.add('hidden');
    document.body.style.overflow = '';
  }

  $('openOrganizerBtn').addEventListener('click', requestOrganizerAccess);
  $('footerOrganizerBtn').addEventListener('click', requestOrganizerAccess);
  $('closeOrganizerBtn').addEventListener('click', closeOrganizer);
  $('organizerModal').addEventListener('click', (e) => {
    if (e.target === $('organizerModal')) closeOrganizer();
  });

  document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.adminTab;
      document.querySelectorAll('.admin-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.admin-tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== target));
    });
  });

  // =========================================================================
  // Live Raffle Roulette Draw (Organizer Only)
  // =========================================================================
  $('spinRaffleBtn').addEventListener('click', async () => {
    if (isSpinningRaffle) return;

    const excludePast = $('excludePastWinners').checked;
    const pastSet = new Set((appState.raffleWinners || []).map((w) => Number(w.raffleNumber)));
    const eligible = appState.confirmations.filter(
      (c) => !excludePast || !pastSet.has(Number(c.raffleNumber))
    );

    if (!eligible.length) {
      $('drawWinnerLabel').textContent = 'Sin participantes elegibles';
      $('drawWinnerName').textContent = appState.confirmations.length
        ? 'Todas las personas confirmadas ya ganaron'
        : 'Confirma al menos una persona primero';
      return;
    }

    isSpinningRaffle = true;
    $('spinRaffleBtn').disabled = true;
    $('drawWinnerLabel').textContent = 'Sorteando entre los confirmados...';
    $('drawWinnerName').textContent = '¡Mucha suerte equipo!';
    $('drawWinnerMeta').textContent = `${eligible.length} números en la tómbola`;

    const winner = eligible[secureRandomInt(eligible.length)];
    const slots = [...document.querySelectorAll('.raffle-slot')];

    let step = 0;
    const totalSteps = 26;
    const runStep = () => {
      slots.forEach((s) => s.classList.remove('is-scanning'));
      const candidate = eligible[step % eligible.length];
      const num = Number(candidate.raffleNumber);
      const slotEl = document.querySelector(`.raffle-slot[data-num="${num}"]`);
      if (slotEl) slotEl.classList.add('is-scanning');

      $('drawOrbNum').textContent = String(num).padStart(2, '0');
      playTickSound(360 + step * 18);
      step++;

      if (step < totalTicksCheck(totalSteps)) {
        const delay = 55 + Math.pow(step / totalSteps, 2.2) * 210;
        setTimeout(runStep, delay);
      } else {
        slots.forEach((s) => s.classList.remove('is-scanning'));
        const winNum = Number(winner.raffleNumber);
        const prize = $('prizeInput').value.trim() || 'Premio Fin de Año';
        $('drawOrbNum').textContent = String(winNum).padStart(2, '0');
        $('drawWinnerLabel').textContent = `🎉 ¡Ganador · ${prize}!`;
        $('drawWinnerName').textContent = winner.name;
        $('drawWinnerMeta').textContent = winner.dish;

        apiRecordWinner(winNum, prize).then(() => {
          renderRaffleBoard(winNum);
          renderOrganizerTable();
        });

        playFanfare();
        launchConfetti();
        isSpinningRaffle = false;
        $('spinRaffleBtn').disabled = false;
      }
    };

    runStep();
  });

  function totalTicksCheck(n) {
    return n;
  }

  $('saveSidesBtn').addEventListener('click', async () => {
    await apiSaveSides({
      guarnicion: $('adminGuarnicion').value,
      carbohidrato: $('adminCarbohidrato').value,
      ensalada: $('adminEnsalada').value,
    });
    renderSides();
    $('saveSidesBtn').textContent = '✓ Guardado';
    setTimeout(() => {
      $('saveSidesBtn').textContent = 'Guardar acompañamientos';
    }, 1800);
  });

  $('downloadExcelBtn').addEventListener('click', () => {
    window.exportCenaExcel(appState);
  });

  $('fillDemoBtn').addEventListener('click', async () => {
    const allDishes = DATA.categories.flatMap((cat) =>
      cat.items.map((item) => ({ category: cat.title, dish: item.name, preps: item.preps }))
    );

    const btn = $('fillDemoBtn');
    btn.disabled = true;
    btn.textContent = 'Generando 19 registros...';

    for (const name of DATA.demoNames) {
      if (appState.confirmations.length >= MAX_GUESTS) break;
      const picked = allDishes[secureRandomInt(allDishes.length)];
      const prep = picked.preps[secureRandomInt(picked.preps.length)];
      try {
        await apiConfirm({
          name,
          category: picked.category,
          dish: picked.dish,
          prep,
          notes: '',
          allowUpdate: false,
        });
      } catch {
        // Skip duplicate
      }
    }

    renderAll();
    btn.disabled = false;
    btn.textContent = 'Simular 19 confirmaciones de prueba';
  });

  $('resetAllBtn').addEventListener('click', async () => {
    if (!confirm('¿Seguro que deseas borrar todas las confirmaciones y reiniciar los 19 números de rifa?')) {
      return;
    }
    await apiResetAll();
    renderAll();
    $('confirmForm').reset();
    showFeedback('');
    $('confirmUpdateBtn').classList.add('hidden');
    $('ticketActive').classList.add('hidden');
    $('ticketIdle').classList.remove('hidden');
    $('drawOrbNum').textContent = '?';
    $('drawWinnerLabel').textContent = 'Listo para sortear';
    $('drawWinnerName').textContent = 'Confirma personas para iniciar';
    $('drawWinnerMeta').textContent = 'Los números se asignan al azar sin repetición';
  });

  // =========================================================================
  // Continuous Ambient Background Music (Zero-Lag Real-Time WebAudio Jazz)
  // =========================================================================
  let audioCtx = null;
  let masterGain = null;
  let musicFilter = null;
  let userPaused = false;
  let schedulerTimer = null;
  let nextMeasureTime = 0;
  let measureIdx = 0;

  const JAZZ_BEAT = 60 / 76;
  const JAZZ_CHORDS = [
    [34, 53, 57, 60, 62],
    [31, 53, 56, 59, 62],
    [36, 51, 55, 58, 62],
    [29, 51, 55, 57, 62],
    [34, 53, 57, 60, 62],
    [41, 51, 55, 56, 60],
    [39, 50, 53, 55, 58],
    [32, 51, 54, 58, 60],
    [38, 53, 57, 60, 64],
    [31, 53, 56, 59, 62],
    [36, 51, 55, 58, 62],
    [29, 51, 55, 57, 62],
    [34, 50, 55, 60, 65],
    [31, 53, 56, 59, 62],
    [36, 51, 55, 58, 62],
    [29, 51, 55, 57, 60],
  ];
  const JAZZ_LINES = [
    [[0.58, 65], [1, 69], [1.6, 72], [2, 74, 1.65]],
    [[0.58, 72], [1, 71], [2.6, 68], [3, 67]],
    [[0, 63, 1.5], [1.6, 65], [2, 67], [2.6, 70], [3, 74]],
    [[0, 72, 1.4], [2, 69], [2.6, 67], [3, 65]],
    [[0, 62, 2], [2.6, 65], [3, 69]],
    [[0, 72, 1.3], [1.6, 68], [2, 67], [3, 63]],
    [[0.6, 62], [1, 65], [1.6, 67], [2, 70, 1.6]],
    [[0, 72, 1.25], [1.6, 70], [2, 66], [3, 63]],
    [[0, 65, 1.6], [1.6, 69], [2, 72], [3, 76]],
    [[0, 74], [0.6, 71], [1, 68, 1.6], [3, 65]],
    [[0.6, 63], [1, 67], [1.6, 70], [2, 74, 1.5]],
    [[0, 72, 1.5], [2, 67], [2.6, 69], [3, 65]],
    [[0, 70, 2.3], [2.6, 67], [3, 65]],
    [[0, 62, 1.5], [2, 65], [2.6, 68], [3, 71]],
    [[0, 72, 1.4], [1.6, 70], [2, 67], [3, 63]],
    [[0, 65], [0.6, 67], [1, 69], [1.6, 72], [2, 70, 1.75]],
  ];

  function ensureAudioCtx() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.38;

      musicFilter = audioCtx.createBiquadFilter();
      musicFilter.type = 'lowpass';
      musicFilter.frequency.value = 1450;
      musicFilter.Q.value = 0.6;

      const delay = audioCtx.createDelay(0.5);
      delay.delayTime.value = 0.19;
      const delayFb = audioCtx.createGain();
      delayFb.gain.value = 0.18;
      delay.connect(delayFb);
      delayFb.connect(delay);

      musicFilter.connect(masterGain);
      musicFilter.connect(delay);
      delay.connect(masterGain);
      masterGain.connect(audioCtx.destination);
      audioCtx.onstatechange = updateMusicButton;
    }
    return audioCtx;
  }

  function scheduleJazzNote(midi, when, beats, peakGain, isBass = false) {
    if (!audioCtx || !musicFilter) return;
    const freq = 440 * 2 ** ((midi - 69) / 12);
    const dur = beats * JAZZ_BEAT;

    const osc = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    const g = audioCtx.createGain();

    osc.type = isBass ? 'triangle' : 'sine';
    osc2.type = isBass ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(freq, when);
    osc2.frequency.setValueAtTime(isBass ? freq * 0.5 : freq * 2, when);

    const g2 = audioCtx.createGain();
    g2.gain.value = isBass ? 0.35 : 0.12;

    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(peakGain, when + (isBass ? 0.015 : 0.028));
    g.gain.exponentialRampToValueAtTime(peakGain * 0.35, when + dur * 0.55);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    osc.connect(g);
    osc2.connect(g2);
    g2.connect(g);
    g.connect(musicFilter);

    osc.start(when);
    osc2.start(when);
    osc.stop(when + dur + 0.04);
    osc2.stop(when + dur + 0.04);
  }

  function scheduleMeasure(mIdx, startWhen) {
    const [root, ...notes] = JAZZ_CHORDS[mIdx % JAZZ_CHORDS.length];
    const line = JAZZ_LINES[mIdx % JAZZ_LINES.length];

    scheduleJazzNote(root, startWhen, 1.85, 0.24, true);
    scheduleJazzNote(root > 35 ? root - 5 : root + 7, startWhen + 2 * JAZZ_BEAT, 1.6, 0.18, true);

    notes.forEach((n, j) => {
      scheduleJazzNote(n, startWhen + 0.025 * j * JAZZ_BEAT, 1.9, 0.075);
      scheduleJazzNote(n, startWhen + (2.58 + 0.018 * j) * JAZZ_BEAT, 1.3, 0.05);
    });

    line.forEach(([b, n, d]) => {
      scheduleJazzNote(n, startWhen + b * JAZZ_BEAT, d || 0.9, 0.125);
    });
  }

  function pumpJazzScheduler() {
    if (!audioCtx || audioCtx.state !== 'running' || userPaused) return;
    const measureDur = 4 * JAZZ_BEAT;
    while (nextMeasureTime < audioCtx.currentTime + 1.5) {
      scheduleMeasure(measureIdx, nextMeasureTime);
      nextMeasureTime += measureDur;
      measureIdx = (measureIdx + 1) % JAZZ_CHORDS.length;
    }
  }

  function updateMusicButton() {
    const running = !userPaused && audioCtx && audioCtx.state === 'running';
    $('musicBtn').setAttribute('aria-pressed', String(Boolean(running)));
    $('musicLabel').textContent = running ? '♫ Música' : userPaused ? 'Silenciada' : '♫ Música';
  }

  function startBackgroundMusic() {
    if (userPaused) return;
    try {
      const ctx = ensureAudioCtx();
      if (!ctx) return;

      const beginLoop = () => {
        if (userPaused || ctx.state !== 'running') return;
        if (nextMeasureTime < ctx.currentTime) {
          nextMeasureTime = ctx.currentTime + 0.03;
        }
        pumpJazzScheduler();
        if (!schedulerTimer) {
          schedulerTimer = setInterval(pumpJazzScheduler, 400);
        }
        updateMusicButton();
      };

      if (ctx.state !== 'running') {
        ctx.resume().then(beginLoop).catch(() => {});
      } else {
        beginLoop();
      }
    } catch {
      // Ignore audio errors
    }
  }

  $('musicBtn').addEventListener('click', () => {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    if (!userPaused && ctx.state === 'running') {
      userPaused = true;
      ctx.suspend().then(updateMusicButton);
    } else {
      userPaused = false;
      nextMeasureTime = 0;
      startBackgroundMusic();
    }
  });

  // Desbloquea y arranca la música en < 5ms al primer toque, clic o tecla
  ['pointerdown', 'touchstart', 'touchend', 'click', 'keydown'].forEach((evt) => {
    document.addEventListener(
      evt,
      (e) => {
        if (e.target.closest('#musicBtn')) return;
        if (!userPaused && (!audioCtx || audioCtx.state !== 'running')) {
          startBackgroundMusic();
        }
      },
      { capture: true, passive: true }
    );
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !userPaused) {
      startBackgroundMusic();
    }
  });

  function playTickSound(freq = 520) {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended' && !userPaused) ctx.resume().catch(() => {});
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.065);
  }

  function playFanfare() {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended' && !userPaused) ctx.resume().catch(() => {});
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.08;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.08, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.48);
    });
  }

  // =========================================================================
  // Ambient Volcanic Embers + Celebration Confetti
  // =========================================================================
  function initEmbers() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = $('emberCanvas');
    const ctx = canvas.getContext('2d');
    let w = (canvas.width = window.innerWidth);
    let h = (canvas.height = window.innerHeight);

    window.addEventListener('resize', () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    });

    const embers = Array.from({ length: 28 }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 1 + Math.random() * 2.2,
      vy: 0.25 + Math.random() * 0.55,
      vx: (Math.random() - 0.5) * 0.35,
      alpha: 0.15 + Math.random() * 0.45,
    }));

    function frame() {
      ctx.clearRect(0, 0, w, h);
      embers.forEach((e) => {
        e.y -= e.vy;
        e.x += e.vx + Math.sin(e.y * 0.012) * 0.2;
        if (e.y < -10) {
          e.y = h + 10;
          e.x = Math.random() * w;
        }
        ctx.beginPath();
        ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(247, 198, 108, ${e.alpha})`;
        ctx.fill();
      });
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function launchConfetti() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = $('confettiCanvas');
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = window.innerWidth);
    const h = (canvas.height = window.innerHeight);
    const colors = ['#f7da96', '#e6bc6b', '#b8422f', '#ffffff', '#4cd48d'];
    const particles = Array.from({ length: 95 }, () => ({
      x: w * (0.25 + Math.random() * 0.5),
      y: h * 0.45,
      vx: (Math.random() - 0.5) * 12,
      vy: -6 - Math.random() * 9,
      size: 5 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.22,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 1,
    }));

    function tick() {
      ctx.clearRect(0, 0, w, h);
      let alive = 0;
      particles.forEach((p) => {
        if (p.life <= 0) return;
        alive++;
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.rot += p.vrot;
        p.life -= 0.012;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.65);
        ctx.restore();
      });
      if (alive > 0) requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, w, h);
    }
    requestAnimationFrame(tick);
  }

  // Scroll Reveal Observer
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.1 }
  );
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

  // Boot
  renderMenu();
  initEmbers();
  startBackgroundMusic();
  loadInitialState();
})();
