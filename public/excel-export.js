window.exportCenaExcel = function exportCenaExcel(state) {
  if (typeof XLSX === 'undefined') {
    alert('La librería de Excel aún no terminó de cargar. Recarga la página e intenta nuevamente.');
    return;
  }

  const confirmations = [...(state.confirmations || [])].sort(
    (a, b) => Number(a.raffleNumber) - Number(b.raffleNumber)
  );
  const sides = state.groupSides || {};
  const winnersMap = new Map();
  (state.raffleWinners || []).forEach((w) => {
    winnersMap.set(Number(w.raffleNumber), w.prize || 'Ganador');
  });

  const wb = XLSX.utils.book_new();

  // =========================================================================
  // HOJA 1: Lista de Personas y Rifa
  // =========================================================================
  const sheet1Rows = [
    ['SINSA · SERVICIO POSTVENTA (CENTRO DE SERVICIOS Y MAESTROS)'],
    ['CENA DE FIN DE AÑO 2026 — PARRILLA VOLCÁNICA (PAQUETE PLUS $25/PERSONA)'],
    ['Fecha del evento:', 'Viernes 18 de diciembre de 2026 · 7:00 p. m.', '', 'Confirmados:', `${confirmations.length} / 19 personas`],
    [
      'Acompañamientos grupales:',
      `Guarnición: ${sides.guarnicion || 'Por definir'}`,
      `Carbohidrato: ${sides.carbohidrato || 'Por definir'}`,
      `Ensalada: ${sides.ensalada || 'Por definir'}`,
      '',
    ],
    [],
    [
      'N°',
      'N° de Rifa (1-19)',
      'Nombre y Apellido',
      'Categoría',
      'Plato Principal',
      'Preparación / 2do Corte',
      'Alergias / Indicaciones',
      'Fecha de Confirmación',
    ],
  ];

  confirmations.forEach((c, idx) => {
    const dt = c.confirmedAt
      ? new Date(c.confirmedAt).toLocaleString('es-NI', {
          dateStyle: 'short',
          timeStyle: 'short',
        })
      : '';
    sheet1Rows.push([
      idx + 1,
      Number(c.raffleNumber),
      c.name,
      c.category || '',
      c.dish,
      c.prep,
      c.notes || 'Ninguna',
      dt,
    ]);
  });

  if (confirmations.length === 0) {
    sheet1Rows.push(['—', '—', 'Sin confirmaciones registradas aún', '', '', '', '', '']);
  } else {
    sheet1Rows.push([]);
    sheet1Rows.push(['TOTAL PERSONAS CONFIRMADAS', confirmations.length, 'DE', 19]);
  }

  const ws1 = XLSX.utils.aoa_to_sheet(sheet1Rows);
  ws1['!cols'] = [
    { wch: 6 },
    { wch: 16 },
    { wch: 30 },
    { wch: 22 },
    { wch: 24 },
    { wch: 26 },
    { wch: 28 },
    { wch: 20 },
  ];
  ws1['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 7 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 7 } },
  ];
  XLSX.utils.book_append_sheet(wb, ws1, 'Lista Personas y Rifa');

  // =========================================================================
  // HOJA 2: Resumen para Restaurante (Cocina)
  // =========================================================================
  const countsMap = new Map();
  confirmations.forEach((c) => {
    const key = `${c.category || 'Plato'}|||${c.dish}|||${c.prep}`;
    countsMap.set(key, (countsMap.get(key) || 0) + 1);
  });

  const sheet2Rows = [
    ['RESUMEN DE PEDIDO PARA COCINA — PARRILLA VOLCÁNICA'],
    ['Evento: Cena Postventa SINSA · Viernes 18 de diciembre de 2026 · 7:00 p. m.'],
    [],
    ['ACOMPAÑAMIENTOS PARA TODOS LOS PLATOS (SELECCIÓN GRUPAL)'],
    ['Guarnición', sides.guarnicion || 'Por definir'],
    ['Carbohidrato', sides.carbohidrato || 'Por definir'],
    ['Ensalada', sides.ensalada || 'Por definir'],
    [],
    ['DETALLE DE PLATOS POR PREPARACIÓN'],
    ['Categoría', 'Plato Principal', 'Preparación / 2do Corte', 'Cantidad'],
  ];

  const sortedDishes = [...countsMap.entries()].sort((a, b) => a[0].localeCompare(b[0], 'es'));
  sortedDishes.forEach(([key, qty]) => {
    const [cat, dish, prep] = key.split('|||');
    sheet2Rows.push([cat, dish, prep, qty]);
  });

  sheet2Rows.push([]);
  sheet2Rows.push(['', '', 'TOTAL PLATOS CONFIRMADOS', confirmations.length]);

  const notesList = confirmations.filter((c) => c.notes && c.notes.trim());
  if (notesList.length > 0) {
    sheet2Rows.push([]);
    sheet2Rows.push(['ALERGIAS / INDICACIONES ESPECIALES']);
    sheet2Rows.push(['Persona', 'Plato', 'Observación']);
    notesList.forEach((c) => {
      sheet2Rows.push([c.name, `${c.dish} (${c.prep})`, c.notes]);
    });
  }

  const ws2 = XLSX.utils.aoa_to_sheet(sheet2Rows);
  ws2['!cols'] = [{ wch: 24 }, { wch: 26 }, { wch: 28 }, { wch: 14 }];
  ws2['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 3 } },
  ];
  XLSX.utils.book_append_sheet(wb, ws2, 'Resumen Restaurante');

  // =========================================================================
  // HOJA 3: Control de Rifa (Números 1 al 19)
  // =========================================================================
  const byNumber = new Map();
  confirmations.forEach((c) => byNumber.set(Number(c.raffleNumber), c));

  const sheet3Rows = [
    ['CONTROL DE RIFA (NÚMEROS DEL 1 AL 19 SIN REPETICIÓN)'],
    ['Cena de Fin de Año · Postventa SINSA 2026'],
    [],
    ['N° de Rifa', 'Estado', 'Persona Asignada', 'Plato Elegido', 'Premio / Sorteo'],
  ];

  for (let n = 1; n <= 19; n++) {
    const guest = byNumber.get(n);
    const prize = winnersMap.get(n) || '';
    if (guest) {
      sheet3Rows.push([
        n,
        'Asignado',
        guest.name,
        `${guest.dish} · ${guest.prep}`,
        prize || 'Participando',
      ]);
    } else {
      sheet3Rows.push([n, 'Disponible', '—', '—', '—']);
    }
  }

  const ws3 = XLSX.utils.aoa_to_sheet(sheet3Rows);
  ws3['!cols'] = [{ wch: 12 }, { wch: 14 }, { wch: 30 }, { wch: 38 }, { wch: 24 }];
  ws3['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 4 } },
  ];
  XLSX.utils.book_append_sheet(wb, ws3, 'Control Rifa 1-19');

  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `Cena_Postventa_SINSA_2026_Parrilla_Volcanica_${stamp}.xlsx`);
};
