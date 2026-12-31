import {FILES, VERSION, download, usable, validate} from "./data.mjs";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// 본문과 확인 시각을 한 번에 저장한다. 브라우저가 저장소 열기조차 허용하지 않을 수 있다.
export function browserRecord(key, value) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("modbench:pve", 1);
    let db, tx, finished = false;
    function finish(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      db?.close();
      if (error) reject(new Error());
      else resolve(result);
    }
    const timer = setTimeout(() => {
      finish(true);
      try { tx?.abort(); } catch { /* 이미 끝난 경우 */ }
    }, 5000);
    open.onblocked = open.onerror = () => finish(true);
    open.onupgradeneeded = () => open.result.createObjectStore("cache");
    open.onsuccess = () => {
      db = open.result;
      if (finished) { db.close(); return; }
      try {
        tx = db.transaction("cache", value === undefined ? "readonly" : "readwrite");
        const store = tx.objectStore("cache");
        const request = value === undefined ? store.get(key) : value === null ? store.delete(key) : store.put(value, key);
        tx.oncomplete = () => finish(false, request.result);
        tx.onabort = () => finish(true);
      } catch { finish(true); }
    };
  });
}

// PvE는 기존 저장 키를 유지한다. PvP와 시즌은 같은 원본·저장본·갱신 요청을 공유한다.
export function modeCaches() {
  const caches = new Map();
  return mode => {
    const source = mode === "pve" ? "pve" : "regular";
    if (!caches.has(source)) {
      const key = source === "pve" ? "snapshot" : "snapshot:regular";
      const cache = dataCache(value => browserRecord(key, value), files => download(files, fetch, source));
      caches.set(source, {cache, restored: cache.restore()});
    }
    return caches.get(source);
  };
}

export function dataCache(storage = value => browserRecord("snapshot", value), fetchFiles = download, now = Date.now) {
  let files = {}, checked = 0, revision = 0, wait = 0, next = 0;
  let pending, problem = "", partial = false, memory = false, outdated = false;
  async function restore() {
    let saved;
    try { saved = await storage(); }
    catch { memory = true; return; }
    if (!saved) return;
    // 저장 모양 번호가 달라도 새로 받기 전까지는 옛 저장본을 쓴다 (윈도 앱과 같음).
    outdated = saved.version !== VERSION;
    for (const name of FILES) {
      try {
        const row = saved.files?.[name];
        validate(name, row);
        if (!Array.isArray(row)) files[name] = row;
      } catch { /* 깨진 파일만 빼고 다시 받는다. */ }
    }
    if (Number.isFinite(saved.checked) && saved.checked > 0 && saved.checked <= now()) checked = saved.checked;
    if (outdated) return;
    if (Number.isFinite(saved.wait)) wait = Math.max(0, Math.min(saved.wait, HOUR));
    if (checked && !wait && FILES.every(name => files[name])) next = checked + HOUR;
  }

  async function update() {
    try {
      const result = await fetchFiles(files);
      files = result.files;
      outdated = false;
      checked = now();
      revision++;
      problem = result.missing.join(", ");
      partial = !!problem;
      wait = partial ? MINUTE : 0;
    } catch (error) {
      partial = false;
      problem = FILES.includes(error.message) ? error.message : "items";
      wait = Math.min(HOUR, Math.max(MINUTE, wait * 2));
    }
    next = now() + (wait || HOUR);
    // 보여 줄 것이 없거나 옛 모양 그대로면 저장본을 덮어쓰지 않는다.
    if (!memory && !outdated && usable(files)) {
      try { await storage({version: VERSION, files, checked, wait}); }
      catch { memory = true; }
    }
  }

  function refresh(force = false) {
    if (pending) return pending;
    if (!force && now() < next && next - now() <= HOUR) return Promise.resolve();
    pending = update().finally(() => { pending = null; });
    return pending;
  }

  return {
    restore, refresh,
    get files() { return files; },
    get status() {
      return {ready: usable(files), checked, revision, problem, partial, memory, updating: !!pending};
    },
  };
}
