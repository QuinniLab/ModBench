// tarkov_api.py와 같은 원본·저장 모양. 남기는 칸을 바꾸면 번호도 올린다.
export const VERSION = 7;
export const OPTIONAL = new Set(["barters", "crafts", "tasks", "hideout", "hideout_ko", "hideout_en", "maps_ko", "maps_en"]);
export const FILES = ["items", "items_ko", "items_en", "traders", "traders_ko", "traders_en", "tasks_ko", "tasks_en", ...OPTIONAL];
const itemFields = [
  "id", "name", "shortName", "types", "categories", "properties",
  "ergonomicsModifier", "recoilModifier", "accuracyModifier", "weight", "velocity",
  "conflictingItems", "conflictingSlotIds", "conflictingCategories", "buyFromTrader",
  "minLevelForFlea", "containsItems", "avg24hPrice", "iconLink", "gridImageLink",
  "baseImageLink", "image512pxLink", "wikiLink",
];
const lists = {
  barters: ["trader", "minTraderLevel", "taskUnlock", "requiredItems", "offeredItem", "buyLimit"],
  crafts: ["station", "level", "productItem", "requiredItems"],
};

export const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const list = (v) => Array.isArray(v) ? v : [];
const pick = (row, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(row, k)).map(k => [k, row[k]]));
const entries = (name, data) => name === "items" || name === "tasks" || lists[name] ? data[name] : data;

export function validate(name, data) {
  const bad = new Error(name);
  if (lists[name]) {
    const rows = Array.isArray(data) ? data : data?.[name];
    if (!Array.isArray(rows) || !rows.length || !rows.every(record)) throw bad;
    return;
  }
  if (!record(data)) throw bad;
  const rows = entries(name, data);
  const valid = name.includes("_") ? v => v === null || typeof v === "string" : record;
  if (!record(rows) || !Object.keys(rows).length || !Object.values(rows).every(valid)) throw bad;
}

function compact(name, data) {
  if (name === "items") {
    const categories = data.itemCategories || {};
    const quest = new Set(Object.keys(categories).filter(k => categories[k]?.normalizedName === "quest-item"));
    const items = [];
    const questItems = [];
    for (const [id, row] of Object.entries(data.items)) {
      if (list(row.categories).some(c => quest.has(c))) questItems.push(id);
      if (list(row.types).some(k => ["gun", "mods", "preset"].includes(k))) items.push([id, pick(row, itemFields)]);
    }
    return {
      items: Object.fromEntries(items), itemCategories: categories, questItems: questItems.sort(),
      fleaMarket: { minPlayerLevel: data.fleaMarket?.minPlayerLevel ?? null, enabled: data.fleaMarket?.enabled ?? null },
      maxPlayerLevel: Object.keys(data.playerLevels || {}).length || null,
    };
  }
  if (lists[name]) return { [name]: data.map(row => pick(row, lists[name])) };
  if (name === "tasks") {
    return { tasks: Object.fromEntries(Object.entries(data.tasks).map(([id, task]) => [id, {
      name: task.name ?? null, trader: task.trader ?? null,
      rewards: list(task.finishRewards?.items).filter(record).map(({item, count = 1}) => ({item: item ?? null, count})),
    }])) };
  }
  if (name === "hideout") {
    return Object.fromEntries(Object.entries(data).map(([id, st]) => [id, {
      name: st.name ?? null, normalizedName: st.normalizedName ?? null,
    }]));
  }
  const kind = name.split("_")[0];
  const keep = {
    items: k => k.endsWith(" Name") || k.endsWith(" ShortName") || !k.includes(" "),
    tasks: k => k.endsWith(" name"),
    maps: k => !k.endsWith("Description"),
  }[kind];
  return keep ? Object.fromEntries(Object.entries(data).filter(([key]) => keep(key))) : data;
}

export function prepare(name, data, saved) {
  validate(name, data);
  const result = compact(name, data);
  validate(name, result);
  if (saved && Object.keys(entries(name, result)).length * 2 < Object.keys(entries(name, saved)).length) {
    throw new Error(name);
  }
  return result;
}

export const usable = files => FILES.every(name => OPTIONAL.has(name) || files[name]);

async function receive(name, request, source) {
  const response = await request("https://json.tarkov.dev/" + source + "/" + name, {cache: "no-cache"});
  if (!response.ok) throw new Error(name);
  return (await response.json()).data;
}

// 한 번에 한 묶음만 바꾼다. 선택 파일만 실패하면 그 파일의 지난 값을 쓴다.
export async function download(saved, request = fetch, source = "pve") {
  const results = await Promise.allSettled(FILES.map(async name => {
    // 응답 본문이 멈춰도 윈도 앱과 같이 60초 뒤에는 저장본을 쓸 수 있게 한다.
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(name)), 60_000);
    });
    try {
      const data = await Promise.race([receive(name, request, source), timeout]);
      return prepare(name, data, saved[name]);
    } finally {
      clearTimeout(timer);
    }
  }));
  const files = {...saved};
  const missing = [];
  results.forEach((result, i) => {
    const name = FILES[i];
    if (result.status === "fulfilled") files[name] = result.value;
    else if (OPTIONAL.has(name)) missing.push(name);
    else throw new Error(name);
  });
  return {files, missing};
}
