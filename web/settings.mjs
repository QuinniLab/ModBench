import {record, list} from "./data.mjs";

const KEY = "modbench:settings";
const FIELDS = ["playerLevel", "traders", "recent", "favorites", "lang", "setupModes"];
const stored = (raw, user) => JSON.stringify({...raw, ...Object.fromEntries(FIELDS.map(k => [k, user[k]]))});
const validId = id => typeof id === "string" && id.length && [...id].length <= 64;
const ids = (value, max) => [...new Set(list(value).filter(validId))].slice(0, max);
const level = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;

// settings._clean과 _view의 PvE 화면 값. 웹에서 쓰지 않는 칸은 기본값이다.
export function clean(value) {
  const raw = record(value) ? value : {};
  const traders = record(raw.traders) ? Object.entries(raw.traders) : [];
  return {
    playerLevel: level(raw.playerLevel, 1000) ? raw.playerLevel : 15,
    traders: Object.fromEntries(traders.filter(([id, v]) => validId(id) && level(v, 10))),
    recent: ids(raw.recent, 6), favorites: ids(raw.favorites, 500),
    lang: typeof raw.lang === "string" && /^[a-z]{2}$/.test(raw.lang) ? raw.lang : "",
    setupModes: ["pve", "pvp", "season"].filter(m => list(raw.setupModes).includes(m)),
    mode: "pve", gameDir: "", partFavorites: [], builds: [], lastSeenVersion: "",
  };
}

export function language(query, saved, browser) {
  return [query, saved].find(v => v === "ko" || v === "en") || (/^ko(?:-|$)/i.test(browser) ? "ko" : "en");
}

export function preferences(storage = () => localStorage) {
  let saved = clean({});
  let problem = "";
  let extra = {};
  let readable = false;
  function read() {
    try {
      const store = storage();
      const text = store.getItem(KEY);
      let raw = {};
      if (text !== null) {
        let invalid = false;
        try {
          raw = JSON.parse(text);
          if (!record(raw)) throw new Error();
        } catch {
          raw = {};
          invalid = true;
        }
        const checked = clean(raw);
        // 모양이 틀린 칸도 원문을 남긴다. 보관할 수 없으면 기존 값에 쓰지 않는다.
        if (invalid || FIELDS.some(k => Object.hasOwn(raw, k) && JSON.stringify(raw[k]) !== JSON.stringify(checked[k]))) {
          saved = checked;
          let key = KEY + ":broken:" + Date.now();
          while (store.getItem(key) !== null) key += "-";
          store.setItem(key, text);
          problem = "recovered";
          store.setItem(KEY, stored(raw, checked));
        }
      }
      extra = raw;
      saved = clean(raw);
      readable = true;
    } catch {
      problem = "unsaved";
    }
  }
  read();
  return {
    get value() { return saved; },
    get problem() { return problem; },
    update(change) {
      // 다른 탭에서 바뀐 칸을 보존한다. 저장 불가 시에는 이 탭의 메모리만 쓴다.
      if (problem !== "unsaved") read();
      saved = clean({...saved, ...change(saved)});
      // 저장이 한 번 실패해도 다음 변경 때 다시 시도한다. 처음부터 못 읽었으면 덮어쓰지 않는다.
      if (readable) {
        try {
          storage().setItem(KEY, stored(extra, saved));
          if (problem === "unsaved") problem = "";
        } catch { problem = "unsaved"; }
      }
      return saved;
    },
  };
}
