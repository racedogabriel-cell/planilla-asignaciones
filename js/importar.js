/**
 * Módulo: Importar
 * Objetivo: Cargar programa desde EPUB o JSON
 * Estado: En desarrollo
 * Sprint: 2
 */
import { getConfig, importPrograma, isEndpointConfigured } from './sheets.js?v=5';
import { invalidateSnapshot, shareWeekPresentations } from './store.js?v=6';
import { generateSlotsForPublication } from './slots.js';
import { escapeHtml, errorNotice, setupNotice } from './dom.js';
import { fileLooksLikeZip, isEpubFile, parseEpubFile } from './epub-parser.js?v=7';

export function importarView() {
  return `<div id="import-root"></div>`;
}

export function bindImportar() {
  const root = document.querySelector('#import-root');
  if (!root) return;

  if (!isEndpointConfigured()) {
    root.innerHTML = setupNotice('Configurá el endpoint en js/config.js antes de importar.');
    return;
  }

  const state = { error: '', message: '', busy: false, preview: null, file: null, sharedOk: false };

  function restoreSelectedFile() {
    const input = root.querySelector('#import-file');
    if (!input || !state.file) return;
    const transfer = new DataTransfer();
    transfer.items.add(state.file);
    input.files = transfer.files;
  }

  function shareSummary(result) {
    if (!result?.total) return 'Ese EPUB no trae fotos ni citas para guardar.';
    if (result.unsupported) {
      return `Fotos y citas listas para ${result.total} semana(s) en este dispositivo. Para verlas en los otros, publicá de nuevo el conector de Apps Script y autorizá Google Drive.`;
    }
    if (!result.shared) {
      const detail = result.lastError ? ` ${result.lastError}` : '';
      return `Fotos y citas listas en este dispositivo. No se pudieron compartir.${detail}`;
    }
    if (result.failed) {
      return `Fotos y citas listas en este dispositivo. Se compartieron ${result.shared} de ${result.total} semanas.`;
    }
    return `Fotos y citas listas en este dispositivo y compartidas para ${result.shared} semana(s).`;
  }

  function render() {
    const weeks = state.preview?.weeks || [];
    const preview = state.preview
      ? `<div class="notice" style="margin-top:12px">
          <strong>${escapeHtml(state.preview.title || 'Programa')}</strong><br />
          ${weeks.length} semana(s), ${state.preview.parts} partes, ${state.preview.slots} huecos.
          <ul>${weeks.map((w) => `<li>${escapeHtml(w.dateLabel || w.weekKey)} — ${escapeHtml(w.bibleReading || '')}</li>`).join('')}</ul>
        </div>`
      : '';
    root.innerHTML = `
      <div class="notice">Elegí la Guía de actividades. Las fotos y las citas se comparten con los otros dispositivos. Si esas semanas ya están en la planilla, las asignaciones se mantienen. Importar a Sheets vuelve a cargar el programa y vacía las asignaciones de esas semanas.</div>
      <form class="card" id="import-form" style="margin-top:14px">
        <label>Archivo EPUB o JSON
          <input class="field" id="import-file" type="file" accept=".epub,.jwpub,application/epub+zip,application/json,.json">
        </label>
        ${state.file ? `<p class="muted">Seleccionado: ${escapeHtml(state.file.name)}</p>` : ''}
        ${preview}
        <div class="toolbar" style="margin-top:14px">
          <button class="button" type="submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Importando…' : 'Importar a Sheets'}</button>
        </div>
        ${state.error ? errorNotice(state.error) : ''}
        ${state.message ? `<p class="save-message">${escapeHtml(state.message)}</p>` : ''}
      </form>
    `;
  }

  async function publicationFromFile(file) {
    const zip = await fileLooksLikeZip(file);
    if (zip || isEpubFile(file)) {
      return parseEpubFile(file);
    }
    const text = await file.text();
    let publication;
    try {
      publication = JSON.parse(text);
    } catch {
      throw new Error('Ese archivo no es un JSON de programa ni un EPUB válido.');
    }
    if (Number(publication.version) !== 1) throw new Error('version debe ser 1.');
    if (!Array.isArray(publication.weeks) || !publication.weeks.length) {
      throw new Error('El JSON no tiene weeks.');
    }
    return publication;
  }

  async function keepPresentations(file) {
    const zip = await fileLooksLikeZip(file);
    if (!zip && !isEpubFile(file)) return;
    state.busy = true;
    state.sharedOk = false;
    state.error = '';
    state.message = '';
    render();
    restoreSelectedFile();
    try {
      const publication = await parseEpubFile(file);
      const presentations = Array.isArray(publication.presentations) ? publication.presentations : [];
      if (state.file !== file) return;
      state.message = presentations.length ? 'Compartiendo fotos y citas…' : '';
      if (presentations.length) {
        render();
        restoreSelectedFile();
      }
      const result = await shareWeekPresentations(presentations, (progress) => {
        if (state.file !== file) return;
        state.message = `Compartiendo fotos y citas (${progress.done} de ${progress.total})…`;
        render();
        restoreSelectedFile();
      });
      if (state.file !== file) return;
      state.sharedOk = Boolean(result.total) && result.shared === result.total && !result.failed && !result.unsupported;
      state.message = shareSummary(result);
    } catch (error) {
      if (state.file !== file) return;
      state.error = error.message || 'No se pudieron leer las fotos y las citas.';
    } finally {
      if (state.file === file) state.busy = false;
      render();
      const input = root.querySelector('#import-file');
      if (input && state.file) {
        const transfer = new DataTransfer();
        transfer.items.add(state.file);
        input.files = transfer.files;
      }
    }
  }

  root.addEventListener('change', (event) => {
    if (!event.isTrusted) return;
    const input = event.target.closest('#import-file');
    if (!input) return;
    state.file = input.files?.[0] || null;
    state.error = '';
    state.message = '';
    state.preview = null;
    render();
    const again = root.querySelector('#import-file');
    if (again && state.file) {
      const transfer = new DataTransfer();
      transfer.items.add(state.file);
      again.files = transfer.files;
    }
    if (state.file) keepPresentations(state.file);
  });

  root.addEventListener('submit', async (event) => {
    if (event.target.id !== 'import-form') return;
    event.preventDefault();
    const file = state.file || document.querySelector('#import-file')?.files?.[0];
    if (!file) {
      state.error = 'Elegí un archivo EPUB o JSON.';
      render();
      return;
    }
    state.file = file;
    state.busy = true;
    state.error = '';
    state.message = '';
    const button = event.target.querySelector('button[type="submit"]');
    if (button) {
      button.disabled = true;
      button.textContent = 'Importando…';
    }
    try {
      const publication = await publicationFromFile(file);
      const presentations = Array.isArray(publication.presentations) ? publication.presentations : [];
      delete publication.presentations;
      const cfg = await getConfig();
      if (cfg.ok === false) throw new Error(cfg.message || cfg.error);
      const hasAux = String(cfg.config?.SalaAuxiliar || '') === 'Sí';
      const slots = generateSlotsForPublication(publication, hasAux);
      const parts = publication.weeks.reduce((n, w) => n + (w.parts?.length || 0), 0);
      state.preview = { title: publication.title, weeks: publication.weeks, parts, slots: slots.length };
      const data = await importPrograma({ publication, slots });
      if (data.ok === false) throw new Error(data.message || data.error);
      state.message = `Importadas ${data.importedWeeks} semana(s), ${data.parts} partes, ${data.slots} huecos.`;
      if (presentations.length && !state.sharedOk) {
        const result = await shareWeekPresentations(presentations);
        state.sharedOk = result.shared === result.total && !result.failed && !result.unsupported;
        if (result.unsupported || result.failed) state.message = `${state.message} ${shareSummary(result)}`;
      }
      await invalidateSnapshot();
    } catch (error) {
      state.error = error.message || 'No se pudo importar.';
    } finally {
      state.busy = false;
      render();
    }
  });

  render();
}
