/**
 * Módulo: Semanas
 * Objetivo: Editor de asignaciones por hueco
 * Estado: En desarrollo
 * Sprint: 1
 */
import { isEndpointConfigured } from './sheets.js?v=4';
import {
  commitAssignment,
  commitWeekDelete,
  ensureWeek,
  hydrateSnapshot,
  peekSnapshot,
  preferredWeekKey,
  refreshSnapshot,
  rememberWeek,
  restoreWeekLocal,
  subscribeSnapshot,
  touchSnapshot,
} from './store.js?v=4';
import { sectionClass, sectionLabel } from './slots.js';
import { escapeHtml, errorNotice, setupNotice } from './dom.js';

export function semanasView() {
  return `<div id="semanas-root"></div>`;
}

export function bindSemanas() {
  const root = document.querySelector('#semanas-root');
  if (!root) return;

  if (!isEndpointConfigured()) {
    root.innerHTML = setupNotice('Configurá js/config.js para listar semanas.');
    return;
  }

  const state = {
    weeks: [],
    semanas: [],
    people: [],
    selected: null,
    semana: null,
    error: '',
    message: '',
    loading: false,
    loadingWeek: false,
    syncLabel: '',
    deferredRender: false,
  };

  let renderedFp = '';

  function toSummary(week) {
    const slots = week.slots || [];
    return {
      weekKey: week.weekKey,
      dateLabel: week.dateLabel,
      bibleReading: week.bibleReading,
      startDate: week.startDate,
      endDate: week.endDate,
      slotCount: slots.length,
      filledCount: slots.filter((slot) => slot.personaId).length,
    };
  }

  function fingerprint(snap) {
    if (!snap?.semanas) return '';
    const weeks = snap.semanas
      .map(
        (week) =>
          `${week.weekKey}:${week.dateLabel || ''}:${week.bibleReading || ''}:${(week.parts || []).length}:${(week.slots || []).map((slot) => slot.personaId || '').join(',')}`,
      )
      .join('|');
    const people = (snap.personas || []).map((person) => `${person.id}:${person.nombre}:${person.activo}`).join('|');
    return `${weeks}#${people}`;
  }

  function adopt(snap) {
    const semanas = snap?.semanas || [];
    state.people = snap?.personas || [];
    state.semanas = semanas;
    state.weeks = semanas.map(toSummary);
    const saved = state.selected || preferredWeekKey();
    const known = semanas.some((week) => week.weekKey === saved);
    if (known) {
      state.selected = saved;
      state.semana = semanas.find((week) => week.weekKey === saved) || null;
      state.loadingWeek = false;
    } else if (!state.loadingWeek) {
      state.selected = semanas[0]?.weekKey || null;
      state.semana = semanas.find((week) => week.weekKey === state.selected) || null;
    }
    if (state.selected && semanas.some((week) => week.weekKey === state.selected)) rememberWeek(state.selected);
  }

  function editing() {
    const el = document.activeElement;
    return Boolean(el && root.contains(el) && el.closest('input, textarea, select'));
  }

  function renderIfIdle() {
    if (!root.isConnected) return;
    if (editing()) {
      state.deferredRender = true;
      return;
    }
    state.deferredRender = false;
    render();
  }

  function fold(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function personName(id) {
    if (!id) return '';
    return state.people.find((p) => String(p.id) === String(id))?.nombre || '';
  }

  function peopleForSlot(huecoClave) {
    const slot = state.semana?.slots.find((s) => s.huecoClave === huecoClave);
    return state.people.filter((p) => p.activo || String(p.id) === String(slot?.personaId || ''));
  }

  function matchesPerson(person, query) {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const name = fold(person.nombre);
    return words.every((word) => name.includes(word));
  }

  function picker(slot, kind) {
    if (!slot) return '';
    const name = personName(slot.personaId);
    const pending = slot.personaId ? '' : ' is-pending';
    const rowClass = kind === 'meeting' ? 'assignment-row is-meeting' : 'assignment-row';
    return `<div class="${rowClass}${pending}">
      <span class="label">${escapeHtml(slot.etiqueta)}</span>
      <div class="person-combo">
        <input
          class="field person-combo-input"
          type="text"
          role="combobox"
          autocomplete="off"
          spellcheck="false"
          aria-autocomplete="list"
          aria-expanded="false"
          placeholder="Escribí un nombre"
          data-slot="${escapeHtml(slot.huecoClave)}"
          data-id="${escapeHtml(slot.personaId || '')}"
          value="${escapeHtml(name)}"
        >
        <ul class="person-combo-list" hidden role="listbox"></ul>
      </div>
    </div>`;
  }

  function meetingSlot(rol) {
    return (state.semana?.slots || []).find(
      (slot) => slot.rol === rol && (slot.partKey === 'meeting' || String(slot.huecoClave).startsWith('meeting|')),
    );
  }

  function songLabel(number) {
    return number != null && number !== '' ? `Canción ${number}` : 'Canción';
  }

  function partMeta(part) {
    const text = String(part.detailText || '')
      .replace(/\(\s*\d+\s*mins?\.?\s*\)/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || text.length > 140) return '';
    return `<div class="part-detail">${escapeHtml(text)}</div>`;
  }

  function partSlotsHtml(slots) {
    const rooms = [...new Set(slots.map((slot) => slot.sala || 'Main'))];
    const showRooms = rooms.includes('Main') && rooms.includes('Auxiliary');
    return rooms
      .sort((a, b) => (a === b ? 0 : a === 'Main' ? -1 : 1))
      .map((room) => {
        const group = slots.filter((slot) => (slot.sala || 'Main') === room);
        const heading = showRooms
          ? `<div class="room-label">${room === 'Auxiliary' ? 'Sala auxiliar' : 'Auditorio principal'}</div>`
          : '';
        return `${heading}<div class="part-slots">${group.map((slot) => picker(slot, 'part')).join('')}</div>`;
      })
      .join('');
  }

  function comboOptions(combo) {
    return [...combo.querySelectorAll('.person-combo-option[data-id]')];
  }

  function setActiveOption(combo, index) {
    const options = comboOptions(combo);
    if (!options.length) {
      combo.dataset.activeIndex = '-1';
      return;
    }
    const next = Math.max(0, Math.min(index, options.length - 1));
    options.forEach((option, i) => option.classList.toggle('is-active', i === next));
    options[next].scrollIntoView({ block: 'nearest' });
    combo.dataset.activeIndex = String(next);
    if (combo.dataset.listFocus === '1') options[next].focus();
  }

  function fillComboList(combo, query) {
    const input = combo.querySelector('.person-combo-input');
    const list = combo.querySelector('.person-combo-list');
    const matches = peopleForSlot(input.dataset.slot).filter((p) => matchesPerson(p, query));
    const rows = [];
    if (!fold(query)) {
      rows.push('<li class="person-combo-option" role="option" tabindex="-1" data-id="">— Sin asignar</li>');
    }
    matches.forEach((person) => {
      rows.push(
        `<li class="person-combo-option" role="option" tabindex="-1" data-id="${escapeHtml(person.id)}">${escapeHtml(person.nombre)}</li>`,
      );
    });
    if (!matches.length && fold(query)) {
      rows.push('<li class="person-combo-empty">Sin coincidencias</li>');
    }
    list.innerHTML = rows.join('');
    const options = comboOptions(combo);
    const currentId = String(input.dataset.id || '');
    let active = 0;
    if (!fold(query)) {
      const assigned = options.findIndex((el) => el.dataset.id && el.dataset.id === currentId);
      active = assigned >= 0 ? assigned : options.findIndex((el) => el.dataset.id);
      if (active < 0) active = 0;
    }
    setActiveOption(combo, active);
  }

  function openCombo(combo, query) {
    const input = combo.querySelector('.person-combo-input');
    const list = combo.querySelector('.person-combo-list');
    fillComboList(combo, query);
    combo.classList.add('is-open');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function restoreInput(input) {
    if (!input) return;
    input.value = personName(input.dataset.id);
  }

  function closeCombo(combo, restore) {
    if (!combo) return;
    const input = combo.querySelector('.person-combo-input');
    const list = combo.querySelector('.person-combo-list');
    combo.classList.remove('is-open', 'is-list-focus');
    combo.dataset.listFocus = '';
    if (list) {
      list.hidden = true;
      list.innerHTML = '';
    }
    if (input) input.setAttribute('aria-expanded', 'false');
    if (restore) restoreInput(input);
  }

  function closeOtherCombos(except) {
    root.querySelectorAll('.person-combo.is-open').forEach((combo) => {
      if (combo !== except) closeCombo(combo, true);
    });
  }

  function editor() {
    if (!state.semana) {
      const text = state.loading || state.loadingWeek
        ? 'Cargando planilla…'
        : 'Elegí una semana o importá un programa en Importar.';
      return `<div class="card empty-state">${text}</div>`;
    }
    const s = state.semana;
    const rest = s.slots.filter((x) => !(x.partKey === 'meeting' || String(x.huecoClave).startsWith('meeting|')));
    const byPart = new Map();
    [...s.parts]
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.number ?? 0) - (b.number ?? 0))
      .forEach((part) => byPart.set(part.partKey, { part, slots: [] }));
    rest.forEach((slot) => {
      if (!byPart.has(slot.partKey)) {
        byPart.set(slot.partKey, { part: { title: slot.partKey, sectionType: '', sortOrder: 999 }, slots: [] });
      }
      byPart.get(slot.partKey).slots.push(slot);
    });

    let lastSection = '';
    const partsHtml = [...byPart.values()]
      .map(({ part, slots }) => {
        let prefix = '';
        if (part.sectionType && part.sectionType !== lastSection) {
          if (part.sectionType === 'LivingAsChristians') {
            prefix += `<p class="program-cue">${escapeHtml(songLabel(s.middleSongNumber))}</p>`;
          }
          lastSection = part.sectionType;
          prefix += `<div class="section-banner ${sectionClass(part.sectionType)}">${escapeHtml(sectionLabel(part.sectionType))}</div>`;
        }
        const mins = part.durationMinutes != null ? ` (${part.durationMinutes} min)` : '';
        return `${prefix}<div class="part-block">
          <div class="part-head">
            <h3>${part.number ? `${part.number}. ` : ''}${escapeHtml(part.title || '')}${escapeHtml(mins)}</h3>
          </div>
          ${partMeta(part)}
          ${partSlotsHtml(slots)}
        </div>`;
      })
      .join('');

    const filled = s.slots.filter((x) => x.personaId).length;
    return `<div class="card week-program">
      <div class="toolbar">
        <span></span>
        <span class="badge ${filled >= s.slots.length ? 'badge-ok' : 'badge-warn'}" data-progress>${filled} / ${s.slots.length}</span>
      </div>
      <div class="week-heading">
        <p class="eyebrow">Programa para la reunión</p>
        <h2>${escapeHtml(s.dateLabel)}</h2>
        <p>${escapeHtml(s.bibleReading || '')}</p>
      </div>
      <div class="section-banner is-treasures">REUNIÓN</div>
      ${picker(meetingSlot('Chairman'), 'meeting')}
      ${picker(meetingSlot('AuxiliaryCounselor'), 'meeting')}
      <p class="program-cue">${escapeHtml(songLabel(s.openingSongNumber))}  ·  Oración inicial</p>
      ${picker(meetingSlot('OpeningPrayer'), 'meeting')}
      ${partsHtml}
      <p class="program-cue is-closing">${escapeHtml(`Palabras de conclusión  ·  ${songLabel(s.closingSongNumber)}  ·  Oración final`)}</p>
      ${picker(meetingSlot('ClosingPrayer'), 'meeting')}
      <p class="save-message" data-save-status></p>
    </div>`;
  }

  const MONTHS = [
    'enero',
    'febrero',
    'marzo',
    'abril',
    'mayo',
    'junio',
    'julio',
    'agosto',
    'septiembre',
    'octubre',
    'noviembre',
    'diciembre',
  ];

  function dateParts(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!match) return null;
    return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
  }

  function tabLabel(week) {
    const start = dateParts(week.startDate);
    const end = dateParts(week.endDate);
    if (!start || !end) return week.dateLabel || week.weekKey;
    const startMonth = MONTHS[start.m - 1];
    const endMonth = MONTHS[end.m - 1];
    if (start.y === end.y && start.m === end.m) return `${start.d}-${end.d} ${startMonth.slice(0, 3)}`;
    if (start.y === end.y) return `${start.d} ${startMonth.slice(0, 3)}–${end.d} ${endMonth.slice(0, 3)}`;
    return `${start.d} ${startMonth.slice(0, 3)} ${start.y} – ${end.d} ${endMonth.slice(0, 3)} ${end.y}`;
  }

  function spokenWeek(week) {
    const start = dateParts(week.startDate);
    const end = dateParts(week.endDate);
    if (!start || !end) {
      const same = String(week.dateLabel || '').match(
        /^(\d+)\s*[-–—]\s*(\d+)\s+de\s+([a-záéíóúñ]+)(?:\s+de\s+20\d{2})?$/i,
      );
      if (same) return `Semana del ${same[1]} al ${same[2]} de ${same[3].toLowerCase()}`;
      return week.dateLabel ? `Semana del ${week.dateLabel}` : 'Semana';
    }
    const startMonth = MONTHS[start.m - 1];
    const endMonth = MONTHS[end.m - 1];
    if (start.y === end.y && start.m === end.m) return `Semana del ${start.d} al ${end.d} de ${startMonth}`;
    if (start.y === end.y) return `Semana del ${start.d} de ${startMonth} al ${end.d} de ${endMonth}`;
    return `Semana del ${start.d} de ${startMonth} de ${start.y} al ${end.d} de ${endMonth} de ${end.y}`;
  }

  function trashIcon() {
    return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M9 3.2h6l.8 1.6H20v1.7H4V4.8h4.2L9 3.2zm-2.2 5h10.4l-.8 11.1a1.4 1.4 0 0 1-1.4 1.3H8.99a1.4 1.4 0 0 1-1.4-1.3L6.8 8.2zM10 10.2v7.1h1.6v-7.1H10zm3.4 0v7.1H15v-7.1h-1.6z"/></svg>`;
  }

  function chevron(direction) {
    const path = direction < 0 ? 'M14.7 5.3 8.2 12l6.5 6.7' : 'M9.3 5.3 15.8 12l-6.5 6.7';
    return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function weekSwitcher() {
    if (!state.weeks.length) {
      const text = state.loading ? 'Cargando planilla…' : 'Sin semanas. Usá Importar.';
      return `<p class="empty-state">${text}</p>`;
    }
    const index = Math.max(0, state.weeks.findIndex((week) => week.weekKey === state.selected));
    const current = state.weeks[index];
    const tabs = state.weeks
      .map((week) => {
        const selected = week.weekKey === state.selected ? 'true' : 'false';
        const label = tabLabel(week);
        const stats = `${week.filledCount || 0} / ${week.slotCount || 0}`;
        return `<div class="week-tab" aria-current="${selected}">
          <button class="week-tab-select" type="button" data-week="${escapeHtml(week.weekKey)}">
            <strong>${escapeHtml(label)}</strong>
            <span data-week-stats="${escapeHtml(week.weekKey)}">${escapeHtml(stats)}</span>
          </button>
          <button class="week-delete" type="button" data-delete-week="${escapeHtml(week.weekKey)}" aria-label="Borrar ${escapeHtml(label)}" title="Borrar semana">
            ${trashIcon()}
          </button>
        </div>`;
      })
      .join('');
    const reading = current?.bibleReading ? `${current.bibleReading} · ` : '';
    const stats = `${current?.filledCount || 0} / ${current?.slotCount || 0}`;
    return `<div class="week-tabs" aria-label="Semanas">${tabs}</div>
      <div class="week-pager">
        <button class="week-step" type="button" data-week-step="-1" aria-label="Semana anterior" ${index <= 0 ? 'disabled' : ''}>
          ${chevron(-1)}
        </button>
        <div class="week-pager-copy">
          <strong>${escapeHtml(spokenWeek(current))}</strong>
          <span>${escapeHtml(reading)}<span data-week-stats="${escapeHtml(current.weekKey)}">${escapeHtml(stats)}</span></span>
          <button class="week-delete" type="button" data-delete-week="${escapeHtml(current.weekKey)}" aria-label="Borrar ${escapeHtml(spokenWeek(current))}" title="Borrar semana">
            ${trashIcon()}
          </button>
        </div>
        <button class="week-step" type="button" data-week-step="1" aria-label="Semana siguiente" ${index >= state.weeks.length - 1 ? 'disabled' : ''}>
          ${chevron(1)}
        </button>
      </div>`;
  }

  function render() {
    const editorScroll = root.querySelector('.week-editor-pane')?.scrollTop || 0;
    root.innerHTML = `
      ${state.error ? errorNotice(state.error) : ''}
      ${state.syncLabel ? `<p class="save-message">${escapeHtml(state.syncLabel)}</p>` : ''}
      <div class="semanas-layout">
        <div class="week-switcher">${weekSwitcher()}</div>
        <div class="week-editor-pane">${editor()}</div>
      </div>
    `;
    const nextEditor = root.querySelector('.week-editor-pane');
    if (nextEditor) nextEditor.scrollTop = editorScroll;
    const tabs = root.querySelector('.week-tabs');
    const currentTab = tabs?.querySelector('[aria-current="true"]');
    if (tabs && currentTab) {
      const left = currentTab.offsetLeft - (tabs.clientWidth - currentTab.offsetWidth) / 2;
      tabs.scrollLeft = Math.max(0, left);
    }
  }

  function setStatus(text, isError) {
    const el = root.querySelector('[data-save-status]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', Boolean(isError));
  }

  function refreshProgress() {
    if (!state.semana) return;
    const filled = state.semana.slots.filter((x) => x.personaId).length;
    const total = state.semana.slots.length;
    const badge = root.querySelector('[data-progress]');
    if (badge) {
      badge.textContent = `${filled} / ${total}`;
      badge.classList.toggle('badge-ok', filled >= total && total > 0);
      badge.classList.toggle('badge-warn', !(filled >= total && total > 0));
    }
    const week = state.weeks.find((w) => w.weekKey === state.selected);
    if (week) week.filledCount = filled;
    const stats = `${filled} / ${week?.slotCount || total}`;
    root.querySelectorAll('[data-week-stats]').forEach((item) => {
      if (item.dataset.weekStats === state.selected) item.textContent = stats;
    });
    root.querySelectorAll('.assignment-row').forEach((row) => {
      const input = row.querySelector('.person-combo-input');
      row.classList.toggle('is-pending', !input?.dataset.id);
    });
  }

  async function assignSlot(huecoClave, personaId, input) {
    if (!state.selected || !state.semana) return;
    const slot = state.semana.slots.find((s) => s.huecoClave === huecoClave);
    const previous = slot?.personaId || null;
    const next = personaId || null;
    if (input) {
      input.dataset.id = next || '';
      input.value = personName(next);
    }
    closeCombo(input?.closest('.person-combo'), false);
    if (String(previous || '') === String(next || '')) return;
    if (slot) slot.personaId = next;
    refreshProgress();
    setStatus('Guardando…');
    try {
      await commitAssignment(state.selected, huecoClave, next);
      if (!slot || String(slot.personaId || '') === String(next || '')) setStatus('Guardado.');
    } catch (error) {
      if (slot && String(slot.personaId || '') === String(next || '')) {
        slot.personaId = previous;
        if (input && input.dataset.id === String(next || '')) {
          input.dataset.id = previous || '';
          input.value = personName(previous);
        }
        refreshProgress();
        touchSnapshot();
      }
      setStatus(error.message, true);
    }
  }

  function confirmCombo(combo) {
    const input = combo.querySelector('.person-combo-input');
    const active = combo.querySelector('.person-combo-option.is-active[data-id]');
    if (active) {
      assignSlot(input.dataset.slot, active.dataset.id, input);
      return true;
    }
    const query = input.value;
    const matches = peopleForSlot(input.dataset.slot).filter((p) => matchesPerson(p, query));
    if (!fold(query)) {
      assignSlot(input.dataset.slot, '', input);
      return true;
    }
    if (matches.length === 1) {
      assignSlot(input.dataset.slot, matches[0].id, input);
      return true;
    }
    const exact = matches.find((p) => fold(p.nombre) === fold(query));
    if (exact) {
      assignSlot(input.dataset.slot, exact.id, input);
      return true;
    }
    restoreInput(input);
    closeCombo(combo, false);
    setStatus('Elegí un nombre de la lista y presioná Enter.', true);
    return false;
  }

  function fieldContext(el) {
    const part = el.closest('.part-block');
    const row = el.closest('.assignment-row');
    let start = part || row;
    if (!start) return el;
    let prev = start.previousElementSibling;
    while (
      prev &&
      (prev.classList.contains('section-banner') || prev.classList.contains('program-cue'))
    ) {
      start = prev;
      prev = prev.previousElementSibling;
    }
    return start;
  }

  /**
   * Ancla el scroll en el contexto del campo ANTERIOR al que tiene el cursor,
   * para que queden visibles el último de arriba y el que se está editando.
   * Si es el primero, usa el propio campo.
   */
  function keepFieldInView(el) {
    const inputs = [...root.querySelectorAll('.person-combo-input')];
    const index = inputs.indexOf(el);
    const anchor = index > 0 ? inputs[index - 1] : el;
    const context = fieldContext(anchor);
    const pane = root.querySelector('.week-editor-pane');
    if (pane) {
      const gap = 10;
      pane.scrollTop += context.getBoundingClientRect().top - pane.getBoundingClientRect().top - gap;
      return;
    }
    const topbar = document.querySelector('.topbar');
    const gap = (topbar ? topbar.getBoundingClientRect().bottom : 72) + 10;
    window.scrollBy({ top: context.getBoundingClientRect().top - gap, left: 0 });
  }

  function focusNeighborInput(input, backward) {
    const inputs = [...root.querySelectorAll('.person-combo-input')];
    const index = inputs.indexOf(input);
    const target = backward ? inputs[index - 1] : inputs[index + 1];
    if (!target) {
      input.blur();
      return;
    }
    window.requestAnimationFrame(() => {
      target.focus();
      target.select();
    });
  }

  function confirmAndAdvance(combo, backward) {
    const input = combo.querySelector('.person-combo-input');
    if (!confirmCombo(combo)) return;
    focusNeighborInput(input, backward);
  }

  function enterComboList(combo) {
    const input = combo.querySelector('.person-combo-input');
    if (!combo.classList.contains('is-open')) openCombo(combo, queryForOpen(input));
    const options = comboOptions(combo);
    if (!options.length) return false;
    combo.dataset.listFocus = '1';
    combo.classList.add('is-list-focus');
    const current = Number(combo.dataset.activeIndex || 0);
    setActiveOption(combo, current);
    return true;
  }

  function deleteErrorMessage(error) {
    const text = String(error?.message || error || '');
    if (/desconocida|no válida|acción no válida/i.test(text)) {
      return 'El conector de la planilla todavía no puede borrar semanas. Actualizá Code.gs y volvé a implementar la aplicación web.';
    }
    return text || 'No se pudo borrar la semana.';
  }

  async function removeWeek(weekKey) {
    const week = state.weeks.find((w) => w.weekKey === weekKey);
    if (!week) return;
    const label = week.dateLabel || weekKey;
    const filled = Number(week.filledCount || 0);
    const total = Number(week.slotCount || 0);
    const progress = total ? ` Tiene ${filled} de ${total} asignaciones.` : '';
    const accepted = window.confirm(
      `¿Borrar la semana «${label}»?${progress}\n\nSe quitan el programa y las asignaciones. No se puede deshacer.`,
    );
    if (!accepted) return;

    state.error = '';
    const { removed, result } = commitWeekDelete(weekKey);
    if (!removed) return;
    try {
      await result;
    } catch (error) {
      restoreWeekLocal(removed);
      state.error = deleteErrorMessage(error);
      render();
    }
  }

  function showWeek(weekKey) {
    if (!weekKey) return;
    if (state.selected === weekKey && state.semana?.weekKey === weekKey) return;
    state.selected = weekKey;
    rememberWeek(weekKey);
    const week = state.semanas.find((item) => item.weekKey === weekKey);
    if (week?.parts) {
      state.semana = week;
      state.error = '';
      state.loadingWeek = false;
      render();
      return;
    }
    state.semana = null;
    state.loadingWeek = true;
    state.error = '';
    render();
    ensureWeek(weekKey)
      .then(() => {
        if (!root.isConnected || state.selected !== weekKey) return;
        adopt(peekSnapshot());
        state.loadingWeek = false;
        renderedFp = fingerprint(peekSnapshot());
        render();
      })
      .catch((error) => {
        if (!root.isConnected || state.selected !== weekKey) return;
        state.loadingWeek = false;
        state.error = error.message || 'No se pudo abrir esa semana.';
        render();
      });
  }

  function stepWeek(delta) {
    const index = state.weeks.findIndex((week) => week.weekKey === state.selected);
    const next = state.weeks[index + delta];
    if (next) showWeek(next.weekKey);
  }

  async function load() {
    const cached = await hydrateSnapshot();
    if (!root.isConnected) return;
    if (cached?.semanas?.length) {
      adopt(cached);
      state.loading = false;
      state.syncLabel = 'Actualizando…';
      renderedFp = fingerprint(cached);
      render();
    } else {
      state.loading = true;
      state.syncLabel = '';
      render();
    }
    try {
      const fresh = await refreshSnapshot();
      if (!root.isConnected) return;
      state.loading = false;
      state.syncLabel = '';
      if (fresh?.semanas) {
        adopt(fresh);
        renderedFp = fingerprint(fresh);
      }
      if (!state.semana && !state.semanas.length) state.error = state.error || '';
      renderIfIdle();
    } catch (error) {
      if (!root.isConnected) return;
      state.loading = false;
      if (state.semanas.length) state.syncLabel = 'Sin conexión: se muestran los datos de este dispositivo.';
      else state.error = error.message;
      renderIfIdle();
    }
  }

  root.addEventListener('focusin', (event) => {
    const input = event.target.closest('.person-combo-input');
    if (!input) return;
    const combo = input.closest('.person-combo');
    closeOtherCombos(combo);
    keepFieldInView(input);
    input.select();
    openCombo(combo, '');
  });

  root.addEventListener('input', (event) => {
    const input = event.target.closest('.person-combo-input');
    if (!input) return;
    openCombo(input.closest('.person-combo'), input.value);
  });

  root.addEventListener('keydown', (event) => {
    const combo = event.target.closest('.person-combo');
    if (!combo) return;
    const input = combo.querySelector('.person-combo-input');
    const inList = combo.dataset.listFocus === '1' || Boolean(event.target.closest('.person-combo-option'));
    const current = Number(combo.dataset.activeIndex || 0);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!combo.classList.contains('is-open')) openCombo(combo, queryForOpen(input));
      else setActiveOption(combo, current + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!combo.classList.contains('is-open')) openCombo(combo, queryForOpen(input));
      else setActiveOption(combo, current - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!combo.classList.contains('is-open')) openCombo(combo, queryForOpen(input));
      confirmAndAdvance(combo, false);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeCombo(combo, true);
      input.blur();
    } else if (event.key === 'Tab') {
      if (event.shiftKey) {
        if (inList) {
          event.preventDefault();
          combo.dataset.listFocus = '';
          combo.classList.remove('is-list-focus');
          input.focus();
          input.select();
        }
        return;
      }
      event.preventDefault();
      if (!inList) {
        if (!enterComboList(combo)) confirmAndAdvance(combo, false);
        return;
      }
      confirmAndAdvance(combo, false);
    }
  });

  root.addEventListener('mousedown', (event) => {
    if (event.target.closest('.person-combo-option[data-id]')) event.preventDefault();
  });

  function queryForOpen(input) {
    return input.value === personName(input.dataset.id) ? '' : input.value;
  }

  root.addEventListener('click', (event) => {
    const deleteBtn = event.target.closest('[data-delete-week]');
    if (deleteBtn) {
      event.preventDefault();
      removeWeek(deleteBtn.dataset.deleteWeek);
      return;
    }
    const stepBtn = event.target.closest('[data-week-step]');
    if (stepBtn && !stepBtn.disabled) {
      stepWeek(Number(stepBtn.dataset.weekStep));
      return;
    }
    const weekBtn = event.target.closest('[data-week]');
    if (weekBtn) {
      showWeek(weekBtn.dataset.week);
      return;
    }
    const option = event.target.closest('.person-combo-option[data-id]');
    if (option) {
      const combo = option.closest('.person-combo');
      const input = combo.querySelector('.person-combo-input');
      assignSlot(input.dataset.slot, option.dataset.id, input);
      return;
    }
    const input = event.target.closest('.person-combo-input');
    if (input) {
      const combo = input.closest('.person-combo');
      closeOtherCombos(combo);
      if (!combo.classList.contains('is-open')) openCombo(combo, queryForOpen(input));
    }
  });

  let swipe = null;

  function swipeBlocked(target) {
    return Boolean(target.closest('input, textarea, select, button, a, .week-tabs, .person-combo'));
  }

  root.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1 || swipeBlocked(event.target)) {
      swipe = null;
      return;
    }
    const touch = event.touches[0];
    swipe = { x: touch.clientX, y: touch.clientY, axis: '' };
  }, { passive: true });

  root.addEventListener('touchmove', (event) => {
    if (!swipe || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - swipe.x;
    const dy = touch.clientY - swipe.y;
    if (!swipe.axis && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
      swipe.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
  }, { passive: true });

  root.addEventListener('touchend', (event) => {
    if (!swipe) return;
    const gesture = swipe;
    swipe = null;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - gesture.x;
    const dy = touch.clientY - gesture.y;
    const horizontal = gesture.axis === 'x' || (gesture.axis !== 'y' && Math.abs(dx) > Math.abs(dy));
    if (!horizontal || Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return;
    stepWeek(dx < 0 ? 1 : -1);
  }, { passive: true });

  root.addEventListener('touchcancel', () => {
    swipe = null;
  });

  root.addEventListener('focusout', (event) => {
    const combo = event.target.closest('.person-combo');
    if (!combo) return;
    const next = event.relatedTarget;
    if (next && combo.contains(next)) return;
    window.setTimeout(() => {
      if (!combo.contains(document.activeElement)) closeCombo(combo, true);
      if (state.deferredRender && !editing()) renderIfIdle();
    }, 0);
  });

  const unsubscribe = subscribeSnapshot((snap) => {
    if (!root.isConnected) {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisible);
      return;
    }
    if (!snap?.semanas) return;
    const fp = fingerprint(snap);
    adopt(snap);
    if (fp === renderedFp) return;
    renderedFp = fp;
    state.loading = false;
    renderIfIdle();
  });

  function onVisible() {
    if (!root.isConnected) {
      document.removeEventListener('visibilitychange', onVisible);
      unsubscribe();
      return;
    }
    if (document.visibilityState !== 'visible') return;
    refreshSnapshot().catch(() => {
      if (!root.isConnected || !state.semanas.length) return;
      state.syncLabel = 'Sin conexión: se muestran los datos de este dispositivo.';
      renderIfIdle();
    });
  }

  document.addEventListener('visibilitychange', onVisible);
  load();
}
