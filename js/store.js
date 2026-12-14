import {
  deleteSemana,
  getPersonas,
  getPresentacion,
  getPresentacionesIndex,
  getSemana,
  getSemanas,
  getSnapshot,
  isUnknownAction,
  saveAsignacion,
  savePresentacion,
} from './sheets.js?v=5';

const DB_NAME = 'planilla-asignaciones';
const DB_STORE = 'kv';
const SNAPSHOT_KEY = 'snapshot';
const SELECTED_WEEK_KEY = 'planilla.semana';

let memory = null;
let epoch = 0;
let persistTimer = 0;
let flushChain = Promise.resolve();
const pending = new Map();
const pendingDeletes = new Set();
const deleteWaiters = new Map();
const listeners = new Set();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key, value) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(value, key);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function saveWeekPresentations(entries) {
  for (const entry of entries || []) {
    if (!entry?.weekKey || !entry.presentation) continue;
    await idbSet(presentationKey(entry.weekKey), entry.presentation);
  }
}

export async function loadWeekPresentation(weekKey) {
  if (!weekKey) return null;
  try {
    return (await idbGet(`wb:${weekKey}`)) || null;
  } catch {
    return null;
  }
}

export async function deleteWeekPresentation(weekKey) {
  if (!weekKey) return;
  try {
    await idbDelete(presentationKey(weekKey));
    await idbDelete(stampKey(weekKey));
  } catch {
    /* la planilla igual puede borrarse */
  }
}

function presentationKey(weekKey) {
  return `wb:${weekKey}`;
}

function stampKey(weekKey) {
  return `wbAt:${weekKey}`;
}

let shareUnsupported = false;
let shareReady = false;
let supportBlock = '';
let probeFailedAt = 0;
let supportPromise = null;
let indexCache = null;
const pushTails = new Map();
let publishChain = null;

function mapIndex(data) {
  const weeks = {};
  const source = data?.weeks || {};
  Object.keys(source).forEach((key) => {
    const updatedAt = source[key]?.updatedAt || '';
    if (updatedAt) weeks[key] = updatedAt;
  });
  return weeks;
}

function rememberIndex(data) {
  indexCache = { at: Date.now(), weeks: mapIndex(data) };
}

export function invalidatePresentationIndex() {
  indexCache = null;
}

async function probeSupport() {
  try {
    const data = await getPresentacionesIndex();
    if (isUnknownAction(data)) {
      shareUnsupported = true;
      supportBlock = '';
      return false;
    }
    if (data?.ok === false) {
      supportBlock = data.message || data.error || 'No se pudieron leer las presentaciones compartidas.';
      probeFailedAt = Date.now();
      return false;
    }
    rememberIndex(data);
    shareReady = true;
    supportBlock = '';
    return true;
  } catch (error) {
    supportBlock = error?.message || 'No hay conexión para compartir las fotos y las citas.';
    probeFailedAt = Date.now();
    return false;
  }
}

async function sharingEnabled() {
  if (shareUnsupported) return false;
  if (shareReady) return true;
  if (probeFailedAt && Date.now() - probeFailedAt < 20000) return false;
  if (!supportPromise) {
    supportPromise = probeSupport().finally(() => {
      supportPromise = null;
    });
  }
  return supportPromise;
}

async function loadStamp(weekKey) {
  try {
    const value = await idbGet(stampKey(weekKey));
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

async function idbKeys() {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAllKeys();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function localPresentationKeys() {
  try {
    const keys = await idbKeys();
    return keys
      .map((key) => String(key))
      .filter((key) => key.startsWith('wb:') && !key.startsWith('wbAt:'))
      .map((key) => key.slice(3))
      .filter((weekKey) => /^\d{4}-\d{2}-\d{2}$/.test(weekKey));
  } catch {
    return [];
  }
}

async function remoteUpdatedAt(weekKey) {
  const fresh = indexCache && Date.now() - indexCache.at < 30000;
  if (!fresh) {
    const data = await getPresentacionesIndex();
    if (isUnknownAction(data)) {
      shareUnsupported = true;
      return '';
    }
    if (data?.ok === false) throw new Error(data.message || data.error || 'No se pudo leer las presentaciones.');
    rememberIndex(data);
  }
  return indexCache?.weeks?.[weekKey] || '';
}

async function pushOnce(weekKey, presentation, force) {
  if (!force) {
    const stamp = await loadStamp(weekKey);
    if (stamp) return { status: 'ok', uploaded: false };
  }
  if (!(await sharingEnabled())) {
    return { status: shareUnsupported ? 'unsupported' : 'error', message: supportBlock };
  }
  try {
    const data = await savePresentacion(weekKey, presentation);
    if (isUnknownAction(data)) {
      shareUnsupported = true;
      return { status: 'unsupported' };
    }
    if (data?.ok === false) {
      return { status: 'error', message: data.message || data.error || 'No se pudo compartir.' };
    }
    await idbSet(stampKey(weekKey), data.updatedAt || new Date().toISOString());
    indexCache = null;
    return { status: 'ok', uploaded: true };
  } catch (error) {
    return { status: 'error', message: error?.message || 'No se pudo compartir.' };
  }
}

function enqueuePush(weekKey, presentation, force) {
  const previous = pushTails.get(weekKey) || Promise.resolve();
  const run = previous.catch(() => {}).then(() => pushOnce(weekKey, presentation, force));
  pushTails.set(weekKey, run);
  return run;
}

async function pullPresentation(weekKey) {
  if (!(await sharingEnabled())) return null;
  try {
    const data = await getPresentacion(weekKey);
    if (isUnknownAction(data)) {
      shareUnsupported = true;
      return null;
    }
    if (data?.ok === false || !data?.presentation) return null;
    await idbSet(presentationKey(weekKey), data.presentation);
    if (data.updatedAt) await idbSet(stampKey(weekKey), data.updatedAt);
    return data.presentation;
  } catch {
    return null;
  }
}

export async function shareWeekPresentations(entries, onProgress) {
  const list = (entries || []).filter((entry) => entry?.weekKey && entry?.presentation);
  await saveWeekPresentations(list);
  if (!list.length) return { shared: 0, failed: 0, unsupported: false, total: 0, lastError: '' };
  const enabled = await sharingEnabled();
  if (!enabled) {
    return {
      shared: 0,
      failed: list.length,
      unsupported: shareUnsupported,
      total: list.length,
      lastError: shareUnsupported ? '' : supportBlock || 'No hay conexión para compartir las fotos y las citas.',
    };
  }
  let shared = 0;
  let failed = 0;
  let lastError = '';
  for (let index = 0; index < list.length; index += 1) {
    if (onProgress) onProgress({ done: index + 1, total: list.length });
    const outcome = await enqueuePush(list[index].weekKey, list[index].presentation, true);
    if (outcome.status === 'ok') shared += 1;
    else {
      failed += 1;
      if (outcome.message) lastError = outcome.message;
      if (outcome.status === 'unsupported') {
        failed += list.length - index - 1;
        break;
      }
    }
  }
  return { shared, failed, unsupported: shareUnsupported, total: list.length, lastError };
}

export async function ensureRemotePresentation(weekKey) {
  if (!weekKey) return { presentation: null, source: 'local' };
  const local = await loadWeekPresentation(weekKey);
  if (!(await sharingEnabled())) return { presentation: local, source: 'local' };
  const stamp = await loadStamp(weekKey);
  if (local && stamp) {
    try {
      const remoteAt = await remoteUpdatedAt(weekKey);
      if (remoteAt && remoteAt > stamp) {
        const downloaded = await pullPresentation(weekKey);
        if (downloaded) return { presentation: downloaded, source: 'remote' };
      }
    } catch {
      /* se sigue mostrando la copia de este dispositivo */
    }
    return { presentation: local, source: 'local' };
  }
  if (local) {
    await enqueuePush(weekKey, local, false);
    return { presentation: local, source: 'local' };
  }
  const downloaded = await pullPresentation(weekKey);
  return { presentation: downloaded, source: downloaded ? 'remote' : 'local' };
}

async function runPublish() {
  const enabled = await sharingEnabled();
  if (!enabled) return { unsupported: shareUnsupported, shared: 0 };
  const keys = await localPresentationKeys();
  let shared = 0;
  for (const weekKey of keys) {
    if (shareUnsupported) break;
    const presentation = await loadWeekPresentation(weekKey);
    if (!presentation) continue;
    const outcome = await enqueuePush(weekKey, presentation, false);
    if (outcome.uploaded) shared += 1;
    if (outcome.status === 'unsupported') break;
  }
  return { unsupported: shareUnsupported, shared };
}

export function publishLocalPresentations() {
  if (!publishChain) {
    publishChain = runPublish().catch(() => ({ unsupported: shareUnsupported, shared: 0 }));
  }
  return publishChain;
}

async function idbDelete(key) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).delete(key);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

function cloneWeek(week) {
  return {
    ...week,
    parts: Array.isArray(week.parts) ? week.parts.map((part) => ({ ...part })) : [],
    slots: Array.isArray(week.slots) ? week.slots.map((slot) => ({ ...slot })) : [],
  };
}

function rememberSelection(weekKey) {
  if (!weekKey) return;
  try {
    localStorage.setItem(SELECTED_WEEK_KEY, weekKey);
  } catch {
    /* el navegador puede bloquear el almacenamiento */
  }
}

export function preferredWeekKey() {
  try {
    return localStorage.getItem(SELECTED_WEEK_KEY) || '';
  } catch {
    return '';
  }
}

export function rememberWeek(weekKey) {
  rememberSelection(weekKey);
}

function emit(reason) {
  listeners.forEach((listener) => listener(memory, reason));
}

export function subscribeSnapshot(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function peekSnapshot() {
  return memory;
}

function persistSoon() {
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistNow().catch(() => {});
  }, 250);
}

export function touchSnapshot() {
  persistSoon();
}

async function persistNow() {
  window.clearTimeout(persistTimer);
  if (!memory) return;
  const token = epoch;
  const record = {
    generatedAt: memory.generatedAt || '',
    personas: memory.personas || [],
    semanas: memory.semanas || [],
    pending: [...pending.values()],
    pendingDeletes: [...pendingDeletes],
  };
  if (token !== epoch) return;
  await idbSet(SNAPSHOT_KEY, record);
}

function applyPending(semanas) {
  const next = (semanas || []).map(cloneWeek).filter((week) => !pendingDeletes.has(week.weekKey));
  pending.forEach((item) => {
    const week = next.find((entry) => entry.weekKey === item.weekKey);
    const slot = week?.slots.find((entry) => entry.huecoClave === item.huecoClave);
    if (slot) slot.personaId = item.personaId || null;
  });
  next.sort((a, b) => String(a.weekKey).localeCompare(String(b.weekKey)));
  return next;
}

function publish(personas, semanas, generatedAt, reason, replace) {
  const merged = replace ? semanas || [] : mergeWeeks(semanas || []);
  memory = {
    generatedAt: generatedAt || new Date().toISOString(),
    personas: personas || memory?.personas || [],
    semanas: applyPending(merged),
  };
  emit(reason);
  persistSoon();
  return memory;
}

function mergeWeeks(incoming) {
  const map = new Map((memory?.semanas || []).map((week) => [week.weekKey, week]));
  incoming.forEach((week) => map.set(week.weekKey, week));
  return [...map.values()];
}

export async function hydrateSnapshot() {
  if (memory?.semanas?.length) return memory;
  let stored = null;
  try {
    stored = await idbGet(SNAPSHOT_KEY);
  } catch {
    stored = null;
  }
  if (!stored?.semanas?.length) return memory;
  pending.clear();
  pendingDeletes.clear();
  (stored.pending || []).forEach((item) => {
    if (!item?.weekKey || !item?.huecoClave) return;
    pending.set(`${item.weekKey}\t${item.huecoClave}`, item);
  });
  (stored.pendingDeletes || []).forEach((key) => pendingDeletes.add(key));
  memory = {
    generatedAt: stored.generatedAt || '',
    personas: stored.personas || [],
    semanas: applyPending(stored.semanas),
  };
  if (pending.size || pendingDeletes.size) flushPending().catch(() => {});
  return memory;
}

async function fetchOneWeek(weekKey) {
  const data = await getSemana(weekKey);
  if (data.ok === false) throw new Error(data.message || data.error || 'No se pudo leer la semana.');
  if (!data.semana) throw new Error('Semana no encontrada.');
  return data.semana;
}

async function fetchLegacy(token, preferredKey) {
  const [weeks, people] = await Promise.all([getSemanas(), getPersonas()]);
  if (token !== epoch) return null;
  if (weeks.ok === false) throw new Error(weeks.message || weeks.error);
  if (people.ok === false) throw new Error(people.message || people.error);
  const personas = people.personas || [];
  const keys = (weeks.semanas || []).map((week) => week.weekKey).filter(Boolean);
  const ordered = preferredKey && keys.includes(preferredKey)
    ? [preferredKey, ...keys.filter((key) => key !== preferredKey)]
    : keys;
  const loaded = [];
  const failed = new Set();
  const previous = new Map((memory?.semanas || []).map((week) => [week.weekKey, week]));
  async function take(key, required) {
    try {
      const semana = await fetchOneWeek(key);
      if (token !== epoch) return;
      loaded.push(semana);
      publish(personas, [semana], new Date().toISOString(), 'remote', false);
    } catch (error) {
      failed.add(key);
      if (required) throw error;
    }
  }
  if (ordered.length) await take(ordered[0], true);
  let cursor = 1;
  async function worker() {
    while (cursor < ordered.length) {
      const key = ordered[cursor];
      cursor += 1;
      if (token !== epoch) return;
      await take(key, false);
    }
  }
  const workers = Math.min(3, Math.max(0, ordered.length - 1));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  if (token !== epoch) return null;
  failed.forEach((key) => {
    if (previous.has(key)) loaded.push(previous.get(key));
  });
  return publish(personas, loaded, new Date().toISOString(), 'remote', true);
}

async function fetchRemote(token) {
  const data = await getSnapshot();
  if (token !== epoch) return null;
  if (isUnknownAction(data)) return fetchLegacy(token, preferredWeekKey());
  if (data.ok === false) throw new Error(data.message || data.error || 'No se pudo leer la planilla.');
  return publish(data.personas || [], data.semanas || [], data.generatedAt, 'remote', true);
}

let refreshChain = null;
let refreshEpoch = -1;

export function refreshSnapshot() {
  if (refreshChain && refreshEpoch === epoch) return refreshChain;
  const token = epoch;
  refreshEpoch = token;
  refreshChain = fetchRemote(token).finally(() => {
    if (refreshEpoch === token) refreshChain = null;
  });
  return refreshChain;
}

export async function invalidateSnapshot() {
  epoch += 1;
  memory = null;
  pending.clear();
  pendingDeletes.clear();
  window.clearTimeout(persistTimer);
  try {
    await idbDelete(SNAPSHOT_KEY);
  } catch {
    /* si IndexedDB falla, la próxima lectura igual pide la planilla */
  }
  emit('remote');
}

export function patchPersona(persona) {
  if (!memory || !persona?.id) return;
  const list = memory.personas || [];
  const index = list.findIndex((item) => String(item.id) === String(persona.id));
  if (index >= 0) list[index] = { ...list[index], ...persona };
  else list.push(persona);
  memory.personas = list;
  persistSoon();
}

export function removeWeekLocal(weekKey) {
  if (!memory) return null;
  const index = memory.semanas.findIndex((week) => week.weekKey === weekKey);
  if (index < 0) return null;
  const [removed] = memory.semanas.splice(index, 1);
  pendingDeletes.add(weekKey);
  for (const key of [...pending.keys()]) {
    if (key.startsWith(`${weekKey}\t`)) {
      const dropped = pending.get(key);
      pending.delete(key);
      dropped?.resolve?.();
    }
  }
  emit('local');
  persistSoon();
  return removed;
}

export function restoreWeekLocal(week) {
  if (!memory || !week?.weekKey) return;
  pendingDeletes.delete(week.weekKey);
  if (!memory.semanas.some((item) => item.weekKey === week.weekKey)) {
    memory.semanas.push(cloneWeek(week));
    memory.semanas.sort((a, b) => String(a.weekKey).localeCompare(String(b.weekKey)));
  }
  emit('local');
  persistSoon();
}

export function confirmWeekDeleted(weekKey) {
  pendingDeletes.delete(weekKey);
  persistSoon();
}

function settleDelete(weekKey, error) {
  const waiter = deleteWaiters.get(weekKey);
  if (!waiter) return;
  deleteWaiters.delete(weekKey);
  if (error) waiter.reject(error);
  else waiter.resolve();
}

async function drainPending() {
  while (pending.size || pendingDeletes.size) {
    if (pendingDeletes.size) {
      const weekKey = pendingDeletes.values().next().value;
      try {
        const data = await deleteSemana(weekKey);
        const missing = /no se encontr/i.test(`${data?.message || ''} ${data?.error || ''}`);
        if (data.ok === false && !missing) throw new Error(data.message || data.error || 'No se pudo borrar la semana.');
        pendingDeletes.delete(weekKey);
        persistSoon();
        settleDelete(weekKey);
      } catch (error) {
        if (!pendingDeletes.has(weekKey)) continue;
        pendingDeletes.delete(weekKey);
        persistSoon();
        settleDelete(weekKey, error);
      }
      continue;
    }
    const [key, item] = pending.entries().next().value;
    try {
      const data = await saveAsignacion(item.weekKey, item.huecoClave, item.personaId);
      if (data.ok === false) throw new Error(data.message || data.error || 'No se pudo guardar.');
      if (pending.get(key) === item) pending.delete(key);
      persistSoon();
      item.resolve?.();
    } catch (error) {
      if (pending.get(key) !== item) continue;
      item.tries = (item.tries || 0) + 1;
      if (item.tries < 3) {
        await delay(600 * item.tries);
        continue;
      }
      pending.delete(key);
      persistSoon();
      item.reject?.(error);
    }
  }
}

function flushPending() {
  const run = flushChain.then(drainPending);
  flushChain = run.catch(() => {});
  return run;
}

export function commitAssignment(weekKey, huecoClave, personaId) {
  const key = `${weekKey}\t${huecoClave}`;
  let resolve;
  let reject;
  const result = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const item = { weekKey, huecoClave, personaId: personaId || null, tries: 0, resolve, reject };
  pending.set(key, item);
  const week = memory?.semanas?.find((entry) => entry.weekKey === weekKey);
  const slot = week?.slots?.find((entry) => entry.huecoClave === huecoClave);
  if (slot) slot.personaId = item.personaId;
  persistSoon();
  flushPending();
  return result;
}

export function commitWeekDelete(weekKey) {
  if (deleteWaiters.has(weekKey)) {
    return { removed: null, result: Promise.resolve() };
  }
  let resolve;
  let reject;
  const result = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  deleteWaiters.set(weekKey, { resolve, reject });
  const removed = removeWeekLocal(weekKey);
  if (!removed) {
    deleteWaiters.delete(weekKey);
    return { removed: null, result: Promise.resolve() };
  }
  flushPending();
  return { removed, result };
}

export async function ensureWeek(weekKey) {
  const existing = memory?.semanas?.find((week) => week.weekKey === weekKey && Array.isArray(week.parts));
  if (existing) return existing;
  const semana = await fetchOneWeek(weekKey);
  const personas = memory?.personas || [];
  const semanas = memory?.semanas?.filter((week) => week.weekKey !== weekKey) || [];
  semanas.push(semana);
  publish(personas, semanas, memory?.generatedAt, 'remote', false);
  return memory?.semanas?.find((week) => week.weekKey === weekKey) || semana;
}
