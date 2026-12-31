import {record, list} from "./data.mjs";

const KEY = "modbench:settings";
export const MODES = ["pve", "pvp", "season"];
const FIELDS = ["playerLevel", "traders", "recent", "favorites", "partFavorites", "builds", "lang",
  "setupModes", "mode", "modeLevels", "lastSeenVersion"];
const stored = (raw, user) => JSON.stringify({...raw, ...Object.fromEntries(FIELDS.map(k => [k, user[k]]))});
export const validId = id => typeof id === "string" && id.length > 0 && [...id].length <= 64;
const ids = (value, max) => [...new Set(list(value).filter(validId))].slice(0, max);
const level = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
const hexId = id => typeof id === "string" && /^[0-9a-f]{1,64}$/.test(id);
export const BUILDS_MAX = 200;
export const FAVORITES_MAX = 500;
export const PART_FAVORITES_MAX = 3000;
export const BUILDS_FILE_MAX = 2 * 1024 * 1024;

export function buildName(value) {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\x00-\x1f\x7f]/g, " ").replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  return [...name].slice(0, 40).join("") || null;
}

export function validBuild(entry) {
  if (!record(entry)) return null;
  const {id, gun, code, saved} = entry;
  const name = buildName(entry.name);
  if (!name || !hexId(id) || !hexId(gun) || typeof code !== "string" || !/^MB\p{Nd}-[A-Za-z0-9_-]{1,6000}$/u.test(code)) return null;
  return {id, name, gun, code, saved: typeof saved === "number" && saved > 0 ? saved : 0};
}

function buildList(value) {
  const builds = new Map();
  for (const raw of list(value)) {
    const b = validBuild(raw);
    if (b && !builds.has(b.id)) builds.set(b.id, b);
    if (builds.size === BUILDS_MAX) break;
  }
  return [...builds.values()];
}

function levels(raw = {}) {
  const traders = record(raw.traders) ? Object.entries(raw.traders) : [];
  return {
    playerLevel: level(raw.playerLevel, 1000) ? raw.playerLevel : 15,
    traders: Object.fromEntries(traders.filter(([id, v]) => validId(id) && level(v, 10))),
  };
}

// 저장할 때는 옛 PvE 칸을 그대로 둔다. 화면에 보낼 때만 현재 모드의 값으로 바꾼다.
function normalize(value) {
  const raw = record(value) ? value : {};
  const modes = record(raw.modeLevels) ? raw.modeLevels : {};
  return {
    ...levels(raw),
    mode: MODES.includes(raw.mode) ? raw.mode : "pve",
    modeLevels: Object.fromEntries(MODES.slice(1).filter(m => record(modes[m])).map(m => [m, levels(modes[m])])),
    recent: ids(raw.recent, 6), favorites: ids(raw.favorites, FAVORITES_MAX),
    lang: typeof raw.lang === "string" && /^[a-z]{2}$/.test(raw.lang) ? raw.lang : "",
    setupModes: MODES.filter(m => list(raw.setupModes).includes(m)),
    gameDir: "", partFavorites: ids(raw.partFavorites, PART_FAVORITES_MAX),
    builds: buildList(raw.builds),
    lastSeenVersion: typeof raw.lastSeenVersion === "string" && /^\d{1,4}(\.\d{1,4}){1,3}$/.test(raw.lastSeenVersion)
      ? raw.lastSeenVersion : "",
  };
}

export function clean(value) {
  const {modeLevels, ...user} = normalize(value);
  return user.mode === "pve" ? user : {...user, ...levels(modeLevels[user.mode])};
}

// 저장을 다시 시도할 때도 클릭 당시 모드에만 적용하고, 다른 탭에서 고친 나머지 레벨은 유지한다.
export function levelChange(mode, body, {maxPlayerLevel, traders}) {
  const player = level(body.playerLevel, maxPlayerLevel) ? body.playerLevel : null;
  const changes = traders.filter(t => level(body.traders?.[t.id], t.maxLevel))
    .map(t => [t.id, body.traders[t.id]]);
  return user => {
    const current = mode === "pve" ? user : levels(user.modeLevels[mode]);
    const next = {playerLevel: player ?? current.playerLevel, traders: {...current.traders, ...Object.fromEntries(changes)}};
    return mode === "pve" ? next : {modeLevels: {...user.modeLevels, [mode]: next}};
  };
}

export function language(query, saved, browser) {
  return [query, saved].find(v => v === "ko" || v === "en") || (/^ko(?:-|$)/i.test(browser) ? "ko" : "en");
}

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
}

// 파일에는 조립의 네 칸만 담고 브라우저 안의 식별자는 내보내지 않는다.
export function exportBuilds({builds, favorites, partFavorites}) {
  return JSON.stringify({program: "ModBench", version: 1, builds: builds.map(({name, gun, code, saved}) =>
    ({name, gun, code, saved})), favorites, partFavorites});
}

export function hasFileData({builds, favorites, partFavorites}) {
  return !!(builds.length || favorites.length || partFavorites.length);
}

export function parseBuilds(text) {
  let file;
  try { file = JSON.parse(text); } catch { throw new Error("invalidFile"); }
  if (!record(file) || file.program !== "ModBench" || file.version !== 1 || !Array.isArray(file.builds)) {
    throw new Error("invalidFile");
  }
  if (file.builds.length > BUILDS_MAX) throw new Error("full");
  const builds = file.builds.map(raw => {
    if (!record(raw) || !Number.isFinite(raw.saved) || raw.saved < 0) throw new Error("invalidFile");
    const build = validBuild({...raw, id: "0"});
    if (!build) throw new Error("invalidFile");
    const {name, gun, code, saved} = build;
    return {name, gun, code, saved};
  });
  // 이전 형식에는 즐겨찾기 칸이 없다. 있는 칸은 모든 항목을 검사한다.
  const readFavorites = key => {
    if (!Object.hasOwn(file, key)) return [];
    if (!Array.isArray(file[key]) || !file[key].every(validId)) throw new Error("invalidFile");
    return [...new Set(file[key])];
  };
  const result = {builds, favorites: readFavorites("favorites"), partFavorites: readFavorites("partFavorites")};
  if (!hasFileData(result)) throw new Error("emptyFile");
  return result;
}

// 잠금 안에서 최신 목록의 개수를 확인하고, 같은 조립도 새로운 식별자로 뒤에 붙인다.
export function appendBuilds(user, {builds, favorites, partFavorites}) {
  if (user.builds.length + builds.length > BUILDS_MAX) throw new Error("full");
  const mergedFavorites = [...new Set([...user.favorites, ...favorites])];
  const mergedParts = [...new Set([...user.partFavorites, ...partFavorites])];
  if (mergedFavorites.length > FAVORITES_MAX) throw new Error("favoritesFull");
  if (mergedParts.length > PART_FAVORITES_MAX) throw new Error("partFavoritesFull");
  const ids = new Set(user.builds.map(b => b.id));
  const entries = builds.map(build => {
    let id;
    do { id = newId(); } while (ids.has(id));
    ids.add(id);
    return {...build, id};
  });
  return {builds: [...user.builds, ...entries], favorites: mergedFavorites, partFavorites: mergedParts};
}

// 다른 탭이 같은 조립을 고치거나 지웠으면 열었을 때의 값으로 덮지 않는다.
export function changeBuild(user, body, remove, original) {
  if (!record(body)) throw new Error("invalid");
  const id = remove ? body.id : body.id || newId();
  if (!hexId(id)) throw new Error("invalid");
  const entry = remove ? null : validBuild({...body, id, saved: Date.now() / 1000});
  if (!remove && !entry) throw new Error("invalid");
  const current = user.builds.find(b => b.id === id);
  if (["id", "name", "gun", "code", "saved"].some(k => current?.[k] !== original?.[k])) throw new Error("conflict");
  const rest = user.builds.filter(b => b.id !== id);
  if (remove) return {builds: rest};
  if (rest.length >= BUILDS_MAX) throw new Error("full");
  return {builds: [entry, ...rest]};
}

function read(store) {
  const text = store.getItem(KEY);
  let raw;
  try { raw = text === null ? {} : JSON.parse(text); } catch { raw = null; }
  const user = normalize(raw);
  const broken = !record(raw) || FIELDS.some(k => Object.hasOwn(raw, k) &&
    JSON.stringify(raw[k]) !== JSON.stringify(user[k]));
  return {text, raw: record(raw) ? raw : {}, user, broken};
}

// 읽기부터 원본 보관·쓰기까지 탭 전체에서 한 번에 하나씩만 한다.
// 잠금이나 보관을 쓸 수 없을 때도 읽은 조립은 보여 주되 저장 성공으로 처리하지 않는다.
export function preferences(storage = () => localStorage, lock = fn => navigator.locks.request(KEY, fn)) {
  let saved = normalize({}), problem = "", recovered = false, readFailed = false;
  let pending = [];
  let backedUp = null;
  let needsRepair = false;
  try {
    const first = read(storage());
    saved = first.user;
    needsRepair = first.broken;
  } catch { problem = "unsaved"; readFailed = true; }

  async function update(change, strict = false) {
    let rejected;
    try {
      return await lock(() => {
        readFailed = true;
        const store = storage();
        const {text, raw, user, broken} = read(store);
        readFailed = false;
        // 저장하지 못한 일반 설정 변경은 값이 아니라 동작을 다시 적용해 다른 탭의 변경을 지킨다.
        saved = pending.reduce((now, again) => normalize({...now, ...again(now)}), user);
        if (broken && text !== backedUp) {
          let key = KEY + ":broken:" + Date.now();
          while (store.getItem(key) !== null) key += "-";
          store.setItem(key, text);
          backedUp = text;
          recovered = true;
        }
        let next = saved;
        if (change) {
          try { next = normalize({...saved, ...change(saved)}); }
          catch (error) { rejected = error; throw error; }
        }
        if (change || broken || pending.length) store.setItem(KEY, stored(raw, next));
        pending = [];
        saved = next;
        problem = recovered ? "recovered" : "";
        return saved;
      });
    } catch (error) {
      if (rejected) throw rejected;
      problem = "unsaved";
      if (strict) throw new Error("unsaved");
      if (change) {
        const patch = change(saved);
        saved = normalize({...saved, ...patch});
        if (!("builds" in patch)) pending.push(change);
      }
      return saved;
    }
  }
  return {
    get value() { return saved; },
    get problem() { return problem; },
    get readFailed() { return readFailed; },
    ready: needsRepair ? update(null) : Promise.resolve(),
    update,
  };
}
