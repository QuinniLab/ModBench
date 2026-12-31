// catalog.py의 홈·조립 계산. 브라우저와 비교 시험에서 같은 함수를 쓴다.
import {list, record} from "./data.mjs";
import {clean} from "./settings.mjs";

const WEAPON_CATEGORY = "5422acb9af1c889c16000029";
const TRADER_ORDER = ["prapor", "therapist", "fence", "skier", "peacekeeper", "mechanic", "ragman",
  "jaeger", "ref", "lightkeeper", "btr-driver"];
const NOW = ["trader", "flea", "barter"];
const OTHER = ["craft", "quest", "raid"];
const string = value => typeof value === "string";
const num = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const int = (value, fallback = 1) => Number.isInteger(value) ? value : fallback;
const price = value => num(value) > 0 && value < 1e12;
const get = (obj, key) => Object.hasOwn(obj, key) ? obj[key] : undefined;

// 파이썬 round처럼 정확히 중간이면 짝수 쪽. 2.675 같은 이진 소수는 곱하기 전에 판정한다.
export function rounded(value, digits = 2) {
  if (!Number.isFinite(value)) return value ?? null;
  const scale = 10 ** digits;
  const scaled = Math.abs(value) * scale;
  const floor = Math.floor(scaled);
  if (scaled - floor === 0.5 && Number.isInteger(Math.abs(value) * 2 ** (digits + 1))) {
    return Math.sign(value) * (floor + floor % 2) / scale;
  }
  return Number(value.toFixed(digits));
}

function translator(files, kind, lang) {
  const main = files[kind + "_" + lang];
  const en = files[kind + "_en"];
  if (!main && !en) return null;
  return key => {
    const text = get(main || {}, key) || get(en || {}, key) || key;
    return string(text) ? text.replace(/[\x00-\x1f\x7f]/g, "") : key;
  };
}

function add(index, key, value) {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push(value);
}

function cost(row) {
  return list(row.requiredItems).filter(r => string(r?.item)).map(r => ({item: r.item, count: num(r.count, 1)}));
}

function indexes(files, corrections) {
  const trades = new Map(), crafts = new Map(), rewards = new Map(), raids = new Map(), parts = new Map();
  const section = key => list(corrections?.[key]?.items).filter(record);
  for (const e of section("raidSources")) {
    if (string(e.item) && (string(e.who) || string(e.map))) {
      add(raids, e.item, Object.fromEntries(["who", "map", "wiki"].filter(k => string(e[k])).map(k => [k, e[k]])));
    }
  }
  for (const e of section("presetParts")) if (string(e.add)) add(parts, e.item, e.add);

  const excluded = new Set(section("excludeBarters")
    .filter(e => Array.isArray(e.requires) && e.requires.every(string))
    .map(e => JSON.stringify([e.trader, e.offered, [...e.requires].sort()])));
  const questItems = new Set(list(files.items.questItems));
  const seen = new Set();
  for (const b of list(files.barters?.barters)) {
    const offered = b.offeredItem;
    if (!string(offered?.item) || !string(b.trader)) continue;
    const needs = cost(b);
    if (needs.some(c => questItems.has(c.item))) continue;
    if (excluded.has(JSON.stringify([b.trader, offered.item, needs.map(c => c.item).sort()]))) continue;
    const key = JSON.stringify([b.trader, b.minTraderLevel, b.taskUnlock, Object.entries(offered).sort(), needs]);
    if (seen.has(key)) continue;
    seen.add(key);
    add(trades, offered.item, b);
  }
  for (const c of list(files.crafts?.crafts)) {
    if (string(c.productItem?.item) && string(c.station)) add(crafts, c.productItem.item, c);
  }
  for (const [id, task] of Object.entries(files.tasks?.tasks || {})) {
    for (const r of list(task.rewards)) if (string(r?.item)) add(rewards, r.item, [id, task.trader ?? null]);
  }
  return {trades, crafts, rewards, raids, parts};
}

function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function order(r) {
  if (r.ready) return [0, r.price == null, r.price || 0, NOW.indexOf(r.kind), r.level];
  if (r.ready === false) return [1, r.level, !!r.quest, NOW.indexOf(r.kind)];
  return [2, OTHER.indexOf(r.kind), r.level || 0];
}

function routesFor(group, index, user, flea, quests) {
  const money = new Map(), barter = new Map(), stations = new Map(), tasks = new Map();
  function offerFor(chosen, kind, item, offer) {
    if (!string(offer?.trader)) return;
    const trader = offer.trader;
    const level = int(offer.minTraderLevel);
    const need = !!offer.taskUnlock && !quests.has(offer.taskUnlock);
    const ready = !need && level <= (get(user.traders, trader) ?? 1);
    const route = {kind, trader, level, item, ready};
    if (kind === "trader" && price(offer.priceRUB)) route.price = offer.priceRUB;
    if (need) route.quest = offer.taskUnlock;
    if (kind === "barter") route.cost = cost(offer);
    // 같은 상인이라도 현금과 교환은 따로. 동점은 먼저 본 프리셋을 남긴다.
    const rank = ready ? [0, route.price == null, route.price || 0, level] : [1, level, need];
    if (!chosen.has(trader) || compare(rank, chosen.get(trader).rank) < 0) chosen.set(trader, {rank, route});
  }
  for (const src of group) {
    for (const o of list(src.buyFromTrader)) offerFor(money, "trader", src.id, o);
    for (const b of index.trades.get(src.id) || []) offerFor(barter, "barter", src.id, b);
    for (const c of index.crafts.get(src.id) || []) {
      const station = c.station, level = int(c.level);
      if (!stations.has(station) || level < stations.get(station).level) {
        stations.set(station, {kind: "craft", station, level, item: src.id, cost: cost(c), ready: null});
      }
    }
    for (const [task, trader] of index.rewards.get(src.id) || []) {
      if (!tasks.has(task)) tasks.set(task, {kind: "quest", task, trader, ready: null});
    }
  }
  const routes = [...money.values(), ...barter.values()].map(entry => entry.route);
  const preset = group[0];
  if (flea?.enabled === true && Number.isInteger(flea.minPlayerLevel) && !list(preset.types).includes("noFlea")) {
    const level = Math.max(flea.minPlayerLevel, int(preset.minLevelForFlea, 0));
    const route = {kind: "flea", level, ready: user.playerLevel >= level};
    if (price(preset.avg24hPrice)) route.price = preset.avg24hPrice;
    routes.push(route);
  }
  routes.push(...stations.values(), ...tasks.values());
  for (const raid of index.raids.get(group.at(-1).id) || []) routes.push({kind: "raid", ...raid, ready: null});
  return routes.sort((a, b) => compare(order(a), order(b)));
}

export function bestPrice(routes) {
  let best = null;
  for (const r of routes) {
    if (r.ready && ["trader", "flea"].includes(r.kind) && price(r.price) && (!best || r.price < best.price)) best = r;
  }
  if (!best) return null;
  const result = {price: rounded(best.price, 0), kind: best.kind};
  if (best.trader) result.trader = best.trader;
  return result;
}

function summary([first]) {
  if (!first) return "none";
  return first.ready ? first.kind : first.ready === false ? "locked" : "other";
}

function tradersFor(files, trades, names) {
  const selling = new Set();
  const items = files.items.items;
  for (const item of Object.values(items)) for (const o of list(item.buyFromTrader)) selling.add(o?.trader);
  for (const [id, rows] of trades) if (Object.hasOwn(items, id)) for (const b of rows) selling.add(b.trader);
  const rank = t => {
    const i = TRADER_ORDER.indexOf(t.normalizedName);
    return i < 0 ? TRADER_ORDER.length : i;
  };
  return Object.entries(files.traders).filter(([id]) => selling.has(id))
    .sort(([, a], [, b]) => rank(a) - rank(b)).map(([id, trader]) => {
      const levels = list(trader.levels).filter(record);
      return {
        id, name: names[id], maxLevel: Math.max(1, ...levels.map(l => int(l.level))),
        playerLevels: Object.fromEntries(levels.map(l => [String(l.level ?? "None"), l.requiredPlayerLevel ?? null])),
      };
    });
}

export function maxLevel(files) {
  const level = int(files.items.maxPlayerLevel, 0);
  return level > 0 ? level : 1000;
}

export function userLevels(user, traders, max) {
  const caps = new Map(traders.map(t => [t.id, t.maxLevel]));
  return {...user, playerLevel: Math.min(user.playerLevel, max),
    traders: Object.fromEntries(Object.entries(user.traders).filter(([id]) => caps.has(id))
      .map(([id, lv]) => [id, Math.min(lv, caps.get(id))]))};
}

function routeNames(files, lang, guns, itemName, traders) {
  const items = new Set(), quests = new Set(), raid = new Set();
  for (const gun of guns) {
    for (const r of gun.routes) {
      if (r.item) items.add(r.item);
      for (const c of r.cost || []) items.add(c.item);
      if (r.quest) quests.add(r.quest);
      if (r.task) quests.add(r.task);
      if (r.who) raid.add(r.who);
      if (r.map) raid.add(r.map + " Name");
    }
  }
  const task = translator(files, "tasks", lang);
  const station = translator(files, "hideout", lang);
  const map = translator(files, "maps", lang);
  return {
    items: Object.fromEntries([...items].map(id => [id, itemName(id + " Name")])),
    quests: Object.fromEntries([...quests].map(id => [id, task(id + " name")])),
    traders,
    stations: station ? Object.fromEntries(Object.entries(files.hideout || {}).map(([id, st]) => [id, station(st.name || id)])) : {},
    raid: map ? Object.fromEntries([...raid].map(key => [key, map(key)])) : {},
  };
}

function presetParts(gun, preset, items, additions) {
  const contents = [];
  for (const row of list(preset.containsItems)) {
    const id = row?.item?.id ?? row?.item;
    const count = int(row?.count);
    if (string(id) && id !== gun.id) contents.push(...Array(count >= 1 && count <= 10 ? count : 1).fill(id));
  }
  const holders = [gun, ...[...new Set(contents)].map(id => get(items, id)).filter(Boolean)];
  const added = [];
  for (const id of new Set(additions)) {
    if (!Object.hasOwn(items, id) || contents.includes(id)) continue;
    for (const holder of holders) {
      const slot = list(holder.properties?.slots).find(s => list(s?.filters?.allowedItems).includes(id));
      if (!slot) continue;
      if (!slot.filters.allowedItems.some(i => contents.includes(i) || added.includes(i))) added.push(id);
      break;
    }
  }
  return {contents, added};
}

function cardStats(gun, preset, items, additions) {
  const stats = preset.properties || {};
  const {contents, added} = presetParts(gun, preset, items, additions);
  if (!added.length) return {
    ergo: rounded(stats.ergonomics), recoilV: rounded(stats.recoilVertical), recoilH: rounded(stats.recoilHorizontal),
  };
  const gp = gun.properties || {};
  const parts = [...contents, ...added].map(id => get(items, id));
  const sum = key => parts.reduce((total, part) => total + num(part?.[key]), 0);
  const factor = 1 + sum("recoilModifier") / 100;
  return {
    ergo: rounded(num(gp.ergonomics) + sum("ergonomicsModifier")),
    recoilV: Math.floor(num(gp.recoilVertical) * factor + 0.5),
    recoilH: Math.floor(num(gp.recoilHorizontal) * factor + 0.5),
  };
}

function context(files, corrections, raw, lang) {
  const index = indexes(files, corrections);
  const itemName = translator(files, "items", lang);
  const traderName = translator(files, "traders", lang);
  const traderNames = Object.fromEntries(Object.entries(files.traders).map(([id, t]) => [id, traderName(t.name ?? "")]));
  const traders = tradersFor(files, index.trades, traderNames);
  const settings = userLevels(clean(raw), traders, maxLevel(files));
  return {index, itemName, traderNames, traders, settings};
}

export function guns(files, corrections, raw, lang, quests = new Set()) {
  const {items, itemCategories: categories = {}, fleaMarket} = files.items;
  const {index, itemName, traderNames, traders, settings} = context(files, corrections, raw, lang);
  const presets = new Map(), counts = new Map(), guns = [];
  for (const item of Object.values(items)) {
    const base = item.properties?.baseItem;
    if (list(item.types).includes("preset") && string(base)) add(presets, base, item);
  }
  for (const gun of Object.values(items)) {
    if (!list(gun.types).includes("gun")) continue;
    const preset = get(items, gun.properties?.defaultPreset || "");
    if (!preset) continue;
    const type = list(gun.categories).find(id => categories[id]?.parent === WEAPON_CATEGORY) ?? null;
    if (type !== null) counts.set(type, (counts.get(type) || 0) + 1);
    const group = [preset, ...(presets.get(gun.id) || []).filter(p => p.id !== preset.id), gun];
    const routes = routesFor(group, index, settings, fleaMarket, quests);
    const name = gun.name ?? "";
    guns.push({
      id: gun.id, name: itemName(name), nameEn: Object.hasOwn(files.items_en, name) ? files.items_en[name] : "",
      shortName: itemName(gun.shortName ?? ""), type, ...cardStats(gun, preset, items, index.parts.get(gun.id)),
      image: preset.image512pxLink || preset.gridImageLink || gun.gridImageLink || null, routes, buy: summary(routes),
    });
  }
  const types = [...counts].sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({id, count, name: itemName(categories[id].name ?? "")}));
  return {guns, types, traders, names: routeNames(files, lang, guns, itemName, traderNames),
    settings, bartersMissing: !files.barters};
}

function slotsOf(item, names, items) {
  return list(item.properties?.slots).filter(s => string(s?.id)).map(s => ({
    id: s.id, name: names(s.name || s.nameId || ""), required: s.required === true,
    allowed: list(s.filters?.allowedItems).filter(id => string(id) && list(get(items, id)?.types).includes("mods")),
  }));
}

// 한 번에 여러 총을 비교할 때 같은 레벨·언어·자료의 색인만 공유한다.
export function gunDetails(files, corrections, raw, lang, quests = new Set()) {
  const {items, fleaMarket} = files.items;
  const {index, itemName, traderNames, traders, settings} = context(files, corrections, raw, lang);
  const partIndex = {...index, raids: new Map()};
  const bareIndex = {trades: new Map(), crafts: new Map(), rewards: new Map(), raids: new Map()};
  const strings = v => list(v).filter(string);
  const integer = v => Number.isInteger(v) || typeof v === "boolean" ? v : null;

  return gunId => {
    const gun = get(items, gunId);
    const gp = gun?.properties || {};
    const preset = get(items, gp.defaultPreset || "");
    if (!list(gun?.types).includes("gun") || !preset) return null;
    const stats = preset.properties || {};
    const parts = new Map(), queue = [gunId], seen = new Set(queue);
    let gunSlots;
    while (queue.length) {
      const id = queue.pop();
      const part = items[id];
      const slots = slotsOf(part, itemName, items);
      if (id === gunId) gunSlots = slots;
      else {
        const routes = routesFor([part], partIndex, settings, fleaMarket, quests);
        // 부품별로 반올림하지 않는다. 조립 화면에서 합계를 낸 뒤 반올림한다.
        parts.set(id, {
          id, name: itemName(part.name ?? ""), shortName: itemName(part.shortName ?? ""),
          icon: part.iconLink || part.gridImageLink || null,
          image: part.image512pxLink || part.gridImageLink || part.iconLink || null,
          ergo: num(part.ergonomicsModifier), recoil: num(part.recoilModifier), weight: num(part.weight),
          capacity: integer(part.properties?.capacity), categories: strings(part.categories),
          conflicts: {items: strings(part.conflictingItems), slots: strings(part.conflictingSlotIds),
            categories: strings(part.conflictingCategories)},
          slots, routes, buy: summary(routes), price: bestPrice(routes),
        });
      }
      for (const slot of slots) for (const next of slot.allowed) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    const {contents, added} = presetParts(gun, preset, items, index.parts.get(gunId));
    return {
      gun: {
        id: gunId, name: itemName(gun.name ?? ""),
        image: preset.image512pxLink || preset.gridImageLink || gun.gridImageLink || null,
        ergo: num(gp.ergonomics), recoilV: num(gp.recoilVertical), recoilH: num(gp.recoilHorizontal),
        weight: num(gun.weight), fireRate: integer(gp.fireRate), slots: gunSlots,
        price: bestPrice(routesFor([gun], bareIndex, settings, fleaMarket, quests)),
        presetStats: {ergo: stats.ergonomics ?? null, recoilV: stats.recoilVertical ?? null,
          recoilH: stats.recoilHorizontal ?? null},
      },
      parts: Object.fromEntries(parts), defaultParts: [...contents, ...added.filter(id => parts.has(id))],
      traders, names: routeNames(files, lang, parts.values(), itemName, traderNames),
      settings, bartersMissing: !files.barters,
      quests: {state: "idle", done: quests.size, folders: 0, rev: 0},
    };
  };
}
