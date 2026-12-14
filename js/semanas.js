/**
 * Módulo: Semanas
 * Objetivo: Editor de asignaciones por hueco
 * Estado: En desarrollo
 * Sprint: 1
 */
import { isEndpointConfigured } from './sheets.js?v=5';
import {
  commitAssignment,
  commitWeekDelete,
  deleteWeekPresentation,
  ensureRemotePresentation,
  ensureWeek,
  hydrateSnapshot,
  invalidatePresentationIndex,
  loadWeekPresentation,
  peekSnapshot,
  preferredWeekKey,
  publishLocalPresentations,
  refreshSnapshot,
  rememberWeek,
  restoreWeekLocal,
  subscribeSnapshot,
  touchSnapshot,
} from './store.js?v=6';
import { sectionClass, sectionLabel } from './slots.js';
import { escapeHtml, errorNotice, setupNotice } from './dom.js';

export function semanasView() {
  return `<div id="semanas-root"></div>`;
}

let refKeyHandler = null;

export function bindSemanas() {
  if (refKeyHandler) document.removeEventListener('keydown', refKeyHandler);
  refKeyHandler = null;
  const root = document.querySelector('#semanas-root');
  if (!root) return;

  if (!isEndpointConfigured()) {
    root.innerHTML = setupNotice('Configurá js/config.js para listar semanas.');
    return;
  }

  refKeyHandler = (event) => {
    if (event.key !== 'Escape' || !root.isConnected) return;
    const win = root.querySelector('[data-ref-window]');
    if (!win || win.hidden) return;
    win.hidden = true;
  };
  document.addEventListener('keydown', refKeyHandler);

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
    presentation: null,
    presentationKey: '',
    presentationToken: 0,
  };
  const presentationChecked = new Map();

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
    ensurePresentation(state.semana?.weekKey || '');
  }

  function ensurePresentation(weekKey) {
    if (!weekKey) return;
    const switched = state.presentationKey !== weekKey;
    const recent = !switched && Date.now() - (presentationChecked.get(weekKey) || 0) < 20000;
    if (recent) return;
    presentationChecked.set(weekKey, Date.now());
    state.presentationKey = weekKey;
    const token = ++state.presentationToken;
    if (switched) state.presentation = null;
    const apply = (presentation) => {
      if (!root.isConnected || token !== state.presentationToken) return;
      if (state.semana?.weekKey !== weekKey || !presentation) return;
      state.presentation = presentation;
      renderIfIdle();
    };
    if (switched || !state.presentation) {
      loadWeekPresentation(weekKey).then(apply).catch(() => {});
    }
    ensureRemotePresentation(weekKey)
      .then((result) => {
        if (!result?.presentation) return;
        if (result.source === 'local' && state.presentation) return;
        apply(result.presentation);
      })
      .catch(() => {});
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

  function songCueHtml(slot, number) {
    const runs = state.presentation?.songs?.[slot]?.runs;
    if (!runs?.length) return escapeHtml(songLabel(number));
    const kept = [];
    let text = '';
    for (const run of runs) {
      kept.push(run);
      text += run.t;
      if (/Canci[oó]n\s+\d+\s*$/i.test(text)) break;
    }
    return runsHtml(kept);
  }

  function runsHtml(runs) {
    const groups = [];
    (runs || []).forEach((run) => {
      const key = run.k || '';
      const prev = groups.at(-1);
      if (prev && key && prev.k === key) prev.runs.push({ ...run });
      else groups.push({ k: key, runs: [{ ...run }] });
    });
    return groups
      .map((group) => {
        const pieces = group.runs.map((run) => ({ ...run }));
        let before = '';
        let after = '';
        if (group.k && pieces.length) {
          const lead = /^\s+/.exec(pieces[0].t);
          if (lead) {
            before = escapeHtml(lead[0]);
            pieces[0].t = pieces[0].t.slice(lead[0].length);
          }
          const last = pieces[pieces.length - 1];
          const trail = /\s+$/.exec(last.t);
          if (trail && trail[0].length < last.t.length) {
            after = escapeHtml(trail[0]);
            last.t = last.t.slice(0, -trail[0].length);
          }
        }
        const inner = pieces
          .filter((run) => run.t)
          .map((run) => {
            let html = escapeHtml(run.t);
            if (run.b) html = `<strong>${html}</strong>`;
            if (run.i) html = `<em>${html}</em>`;
            return html;
          })
          .join('');
        if (!group.k || !inner) return before + inner + after;
        return `${before}<button type="button" class="cite-link" data-cite="${escapeHtml(group.k)}">${inner}</button>${after}`;
      })
      .join('');
  }

  function paragraphHtml(paragraph) {
    const cls = ['part-copy'];
    if (paragraph.bullet) cls.push('is-bullet');
    if (paragraph.question) cls.push('is-question');
    if (paragraph.gap) cls.push('has-gap');
    return `<p class="${cls.join(' ')}">${runsHtml(paragraph.runs)}</p>`;
  }

  function photoHtml(image, index, total) {
    if (!image?.src?.startsWith('data:image')) return '';
    const badge = total > 1 ? `<span class="part-photo-index">${index + 1}</span>` : '';
    return `<figure class="part-photo">${badge}<img src="${image.src}" alt="${escapeHtml(image.alt || '')}"></figure>`;
  }

  function partMeta(part) {
    const text = String(part.detailText || '')
      .replace(/\(\s*\d+\s*mins?\.?\s*\)/gi, ' ')
      .replace(/\bRespuesta\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return '';
    return `<p class="part-copy">${escapeHtml(text)}</p>`;
  }

  function partVisual(part) {
    const rich = state.presentation?.parts?.[String(part.number ?? '')];
    if (!rich) return { above: '', body: partMeta(part) };
    const above = rich.above || [];
    const blocks = rich.blocks || [];
    const total = above.length + blocks.filter((block) => block.t === 'img').length;
    let index = 0;
    return {
      above: above.map((image) => photoHtml(image, index++, total)).join(''),
      body: blocks
        .map((block) => (block.t === 'img' ? photoHtml(block, index++, total) : paragraphHtml(block)))
        .join(''),
    };
  }

  function referenceWindow() {
    return `<div class="ref-window" data-ref-window hidden>
      <div class="ref-window-bar">
        <strong data-ref-title>Referencia</strong>
        <button type="button" class="ref-window-close" data-ref-close aria-label="Cerrar">×</button>
      </div>
      <div class="ref-window-body" data-ref-body></div>
      <p class="ref-window-actions"><a class="button button-secondary" data-ref-open hidden target="_blank" rel="noopener noreferrer">Abrir en el navegador</a></p>
    </div>`;
  }

  function openReference(key) {
    const cite = state.presentation?.citations?.[key];
    const win = root.querySelector('[data-ref-window]');
    if (!cite || !win) return;
    closeOtherCombos(null);
    win.querySelector('[data-ref-title]').textContent = cite.heading || 'Referencia';
    const paragraphs = cite.paragraphs || [];
    win.querySelector('[data-ref-body]').innerHTML = paragraphs.length
      ? paragraphs.map(paragraphHtml).join('')
      : `<p class="part-copy">${escapeHtml(cite.url || 'Esta referencia no trae texto en el archivo.')}</p>`;
    const link = win.querySelector('[data-ref-open]');
    if (cite.url) {
      link.href = cite.url;
      link.hidden = false;
    } else {
      link.hidden = true;
      link.removeAttribute('href');
    }
    win.hidden = false;
    win.querySelector('[data-ref-body]').scrollTop = 0;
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
            prefix += `<p class="program-cue">${songCueHtml('middle', s.middleSongNumber)}</p>`;
          }
          lastSection = part.sectionType;
          prefix += `<div class="section-banner ${sectionClass(part.sectionType)}">${escapeHtml(sectionLabel(part.sectionType))}</div>`;
        }
        const mins = part.durationMinutes != null ? ` (${part.durationMinutes} min)` : '';
        const visual = partVisual(part);
        return `${prefix}<div class="part-block">
          ${visual.above}
          <div class="part-head">
            <h3>${part.number ? `${part.number}. ` : ''}${escapeHtml(part.title || '')}${escapeHtml(mins)}</h3>
          </div>
          ${visual.body}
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
      <p class="program-cue">${songCueHtml('opening', s.openingSongNumber)}  ·  Oración inicial</p>
      ${picker(meetingSlot('OpeningPrayer'), 'meeting')}
      ${partsHtml}
      <p class="program-cue is-closing">Palabras de conclusión  ·  ${songCueHtml('closing', s.closingSongNumber)}  ·  Oración final</p>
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
        </div>
        <button class="week-delete" type="button" data-delete-week="${escapeHtml(current.weekKey)}" aria-label="Borrar ${escapeHtml(spokenWeek(current))}" title="Borrar semana">
          ${trashIcon()}
        </button>
        <button class="week-step" type="button" data-week-step="1" aria-label="Semana siguiente" ${index >= state.weeks.length - 1 ? 'disabled' : ''}>
          ${chevron(1)}
        </button>
      </div>`;
  }

  let enterAtTop = false;

  function render() {
    const editorScroll = enterAtTop ? 0 : root.querySelector('.week-editor-pane')?.scrollTop || 0;
    root.innerHTML = `
      ${state.error ? errorNotice(state.error) : ''}
      ${state.syncLabel ? `<p class="save-message">${escapeHtml(state.syncLabel)}</p>` : ''}
      <div class="semanas-layout">
        <div class="week-switcher">${weekSwitcher()}</div>
        <div class="week-editor-pane">${editor()}</div>
      </div>
      ${referenceWindow()}
    `;
    const nextEditor = root.querySelector('.week-editor-pane');
    if (nextEditor) nextEditor.scrollTop = editorScroll;
    if (enterAtTop) {
      enterAtTop = false;
      const switcher = root.querySelector('.week-switcher');
      if (switcher) {
        const top = switcher.getBoundingClientRect().top + window.scrollY - 8;
        if (window.scrollY > top) window.scrollTo(0, Math.max(0, top));
      }
    }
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
      await deleteWeekPresentation(weekKey);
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
      ensurePresentation(weekKey);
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
    const cite = event.target.closest('[data-cite]');
    if (cite) {
      event.preventDefault();
      openReference(cite.dataset.cite);
      return;
    }
    if (event.target.closest('[data-ref-close]')) {
      const win = root.querySelector('[data-ref-window]');
      if (win) win.hidden = true;
      return;
    }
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
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function swipeBlocked(target) {
    return Boolean(
      target.closest('input, textarea, select, button, a, .week-tabs, .week-pager, .person-combo, .ref-window'),
    );
  }

  function weekCard() {
    return root.querySelector('.week-program');
  }

  function weekNeighbor(delta) {
    const index = state.weeks.findIndex((week) => week.weekKey === state.selected);
    return state.weeks[index + delta] || null;
  }

  function canStartSwipe(target) {
    if (!state.semana || state.weeks.length < 2) return false;
    if (!target.closest('.week-editor-pane')) return false;
    if (root.querySelector('.person-combo.is-open')) return false;
    const ref = root.querySelector('[data-ref-window]');
    if (ref && !ref.hidden) return false;
    return !swipeBlocked(target);
  }

  function placeCard(card, x, animate) {
    if (!card) return;
    card.style.transition = animate && !reduceMotion ? 'transform 260ms cubic-bezier(.22, .7, .25, 1)' : 'none';
    card.style.transform = x ? `translate3d(${Math.round(x)}px,0,0)` : '';
  }

  root.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 1 || !canStartSwipe(event.target)) {
      swipe = null;
      return;
    }
    const touch = event.touches[0];
    swipe = {
      x: touch.clientX,
      y: touch.clientY,
      t: event.timeStamp,
      axis: '',
    };
  }, { passive: true });

  root.addEventListener('touchmove', (event) => {
    if (!swipe || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - swipe.x;
    const dy = touch.clientY - swipe.y;
    if (!swipe.axis) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      swipe.axis = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y';
    }
    if (swipe.axis !== 'x') return;
    if (event.cancelable) event.preventDefault();
    const card = weekCard();
    const dir = dx < 0 ? 1 : -1;
    const offset = weekNeighbor(dir) ? dx : dx * 0.22;
    placeCard(card, offset, false);
  }, { passive: false });

  function finishSwipe(event) {
    if (!swipe) return;
    const gesture = swipe;
    swipe = null;
    const card = weekCard();
    if (!card || gesture.axis !== 'x') {
      placeCard(card, 0, true);
      return;
    }
    const touch = event.changedTouches[0];
    const dx = touch.clientX - gesture.x;
    const elapsed = Math.max(1, event.timeStamp - gesture.t);
    const velocity = dx / elapsed;
    const width = card.getBoundingClientRect().width || 320;
    const threshold = Math.min(88, width * 0.22);
    const dir = dx < 0 ? 1 : -1;
    const flung = Math.abs(dx) > 28 && Math.abs(velocity) > 0.45 && elapsed < 420 && Math.sign(velocity) === Math.sign(dx);
    const commit = (Math.abs(dx) >= threshold || flung) && weekNeighbor(dir);
    if (!commit) {
      placeCard(card, 0, true);
      return;
    }
    if (reduceMotion) {
      enterAtTop = true;
      stepWeek(dir);
      return;
    }
    const target = dir > 0 ? -width : width;
    placeCard(card, target, true);
    let settled = false;
    const go = () => {
      if (settled) return;
      settled = true;
      enterAtTop = true;
      stepWeek(dir);
      const next = weekCard();
      if (!next) return;
      placeCard(next, dir > 0 ? Math.min(72, width * 0.16) : -Math.min(72, width * 0.16), false);
      requestAnimationFrame(() => placeCard(next, 0, true));
    };
    card.addEventListener('transitionend', go, { once: true });
    window.setTimeout(go, 320);
  }

  root.addEventListener('touchend', finishSwipe);
  root.addEventListener('touchcancel', () => {
    const card = weekCard();
    swipe = null;
    placeCard(card, 0, true);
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
    if (state.selected) {
      invalidatePresentationIndex();
      presentationChecked.delete(state.selected);
      ensurePresentation(state.selected);
    }
  }

  document.addEventListener('visibilitychange', onVisible);
  load();
  publishLocalPresentations().catch(() => {});
}
