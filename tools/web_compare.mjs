// 표준 입력의 경우들을 같은 원본으로 계산. 인자가 없으면 인터넷 없이 작은 자료로 시험한다.
import assert from "node:assert/strict";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {isDeepStrictEqual} from "node:util";
import {createContext, runInContext} from "node:vm";
import {FILES, OPTIONAL, VERSION, prepare, download} from "../web/data.mjs";
import {dataCache} from "../web/cache.mjs";
import {guns, gunDetails, bestPrice} from "../web/catalog.mjs";
import {clean, levelChange, language, preferences, changeBuild, validBuild, BUILDS_MAX,
  FAVORITES_MAX, PART_FAVORITES_MAX, hasFileData, exportBuilds, parseBuilds, appendBuilds} from "../web/settings.mjs";
import {recommend, front_2d} from "../web/recommend.mjs";
import {validate, calculate, stopCalculation} from "../web/recommend-request.mjs";

const read = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
const corrections = read(new URL("../data/corrections.json", import.meta.url));

function fixture() {
  const a = "a".repeat(24), m = "d".repeat(24), n = "e".repeat(24);
  return {
    items: {
      items: {
        [a]: {id: a, name: "a Name", shortName: "a ShortName", types: ["gun"], categories: ["cat"],
          properties: {defaultPreset: "b", ergonomics: 30, recoilVertical: 50, recoilHorizontal: 80,
            slots: [{id: "seat", nameId: "seat", required: true, filters: {allowedItems: [m, n, "b", "gone"]}}]}},
        b: {id: "b", types: ["preset"], properties: {baseItem: a, ergonomics: 2.675, recoilVertical: 3.125},
          buyFromTrader: [{trader: "s", minTraderLevel: 2, priceRUB: 20.5}, {trader: "s", taskUnlock: "q", priceRUB: 11}],
          minLevelForFlea: 16, avg24hPrice: 25},
        c: {id: "c", types: ["preset"], properties: {baseItem: a}, buyFromTrader: [{trader: "s", priceRUB: 50}]},
        [m]: {id: m, types: ["mods"], recoilModifier: -5, ergonomicsModifier: -2, weight: 0.064,
          name: "m Name", buyFromTrader: [{trader: "s", taskUnlock: "q", priceRUB: 12.5}],
          properties: {slots: [{id: "child", filters: {allowedItems: [n]}}]}},
        [n]: {id: n, types: ["mods"], weight: 0.007, properties: {capacity: 30}, conflictingItems: ["other", 2]},
        event: {id: "event", categories: ["eventCat"]},
      },
      itemCategories: {cat: {parent: "5422acb9af1c889c16000029", name: "cat Name"}, eventCat: {normalizedName: "quest-item"}},
      fleaMarket: {enabled: true, minPlayerLevel: 15}, playerLevels: Array(40).fill({}),
    },
    items_en: {"a Name": "Test\b", "a ShortName": "A", "cat Name": "Type", "m Name": "M"},
    items_ko: {"a Name": null, "a ShortName": "ㄱ"},
    traders: {s: {name: "S", normalizedName: "skier", levels: [{level: 1}, {level: 2, requiredPlayerLevel: 10}]}},
    traders_en: {S: "Shop"}, traders_ko: {S: null},
    tasks: {tasks: {q: {trader: "s", finishRewards: {items: [{item: a}, {item: "b"}]}}}},
    tasks_ko: {"q name": null}, tasks_en: {"q name": "Task"},
    barters: [{trader: "s", offeredItem: {item: "b"}, requiredItems: [{item: "event"}]},
      {trader: "s", offeredItem: {item: "c"}, requiredItems: [{item: m, count: 2}]}],
    crafts: [3, 2].map(level => ({level, station: "h", productItem: {item: "b"}})),
    hideout: {h: {name: "H"}}, hideout_ko: {H: null}, hideout_en: {H: "Station"},
    maps_ko: {who: null}, maps_en: {who: "Test"},
  };
}

function fromFolder(folder) {
  const files = {};
  for (const name of FILES) {
    const path = [join(folder, name + ".json"), join(folder, name)].find(p => existsSync(p));
    if (!path && OPTIONAL.has(name)) continue;
    const body = read(path);
    files[name] = prepare(name, Object.hasOwn(body, "data") ? body.data : body);
  }
  return files;
}

async function cacheChecks(files) {
  let stamp = 100, calls = 0, fail = false;
  let snapshot = {version: VERSION - 1, files, checked: stamp};
  const storage = async value => {
    if (value) snapshot = value;
    return snapshot;
  };
  const fetchFiles = async () => {
    calls++;
    if (fail) throw new Error("items");
    return {files, missing: []};
  };
  const create = () => dataCache(storage, fetchFiles, () => stamp);
  let cache = create();
  await cache.restore();
  assert.equal(cache.status.ready, true); // 옛 모양 저장본도 보여 주고 바로 다시 받는다.
  await Promise.all([cache.refresh(), cache.refresh(true)]);
  assert.equal(calls, 1);
  cache = create();
  await cache.restore();
  assert.equal(cache.status.ready, true);
  stamp += 3599999;
  await cache.refresh();
  assert.equal(calls, 1);
  stamp++;
  fail = true;
  await cache.refresh();
  assert.equal(calls, 2);
  assert.equal(cache.status.checked, 100);
  assert.equal(cache.status.ready, true);
  for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
    const before = calls;
    stamp += minutes * 60000 - 1;
    await cache.refresh();
    assert.equal(calls, before);
    stamp++;
    await cache.refresh();
    assert.equal(calls, before + 1);
  }
  fail = false;
  await cache.refresh(true);
  assert.equal(cache.status.problem, "");
  snapshot.files = {...files, items: {items: {}}};
  cache = create();
  await cache.restore();
  assert.equal(cache.status.ready, false);
  await cache.refresh();
  assert.equal(cache.status.ready, true);
  cache = dataCache(async () => { throw new Error(); }, fetchFiles);
  await cache.restore();
  fail = true;
  await cache.refresh();
  assert.equal(cache.status.ready, false);
  fail = false;
  await cache.refresh(true);
  assert.equal(cache.status.memory, true);
  assert.equal(cache.status.ready, true);
}

async function offline() {
  const raw = fixture();
  const request = async (url, options) => {
    assert.deepEqual(options, {cache: "no-cache"});
    const data = raw[url.split("/").at(-1)];
    return {ok: !!data, json: async () => ({data})};
  };
  const {files} = await download({}, request);
  await cacheChecks(files);
  const first = (user, done) => guns(files, {}, user, "ko", done).guns[0];
  assert.equal(first().name, "Test");
  assert.equal(first().ergo, 2.67);
  assert.equal(first().recoilV, 3.12);
  assert.equal(first().routes.find(r => r.kind === "flea").ready, false);
  assert.equal(first({playerLevel: 16}).routes.find(r => r.kind === "flea").ready, true);
  assert.equal(bestPrice(first().routes).price, 50);
  assert.equal(bestPrice(first({traders: {s: 2}}).routes).price, 20);
  assert.equal(bestPrice(first({}, new Set(["q"])).routes).price, 11);
  assert.deepEqual(first().routes.map(r => r.kind), ["trader", "barter", "flea", "craft", "quest"]);
  assert.equal(first().routes[3].level, 2);
  const a = first().id, m = "d".repeat(24);
  const corrected = guns(files, {
    presetParts: {items: [{item: a, add: m}]},
    excludeBarters: {items: [{trader: "s", offered: "c", requires: [m]}]},
    raidSources: {items: [{item: a, who: "who"}]},
  }, {}, "ko");
  assert.equal(corrected.guns[0].recoilV, 48);
  assert.equal(corrected.guns[0].ergo, 28);
  assert.equal(corrected.guns[0].routes.some(r => r.kind === "barter"), false);
  assert.equal(corrected.names.raid.who, "Test");
  delete raw.barters;
  assert.equal((await download(files, request)).files.barters, files.barters);
  assert.equal(guns((await download({}, request)).files, {}, {}, "en").bartersMissing, true);
  assert.throws(() => prepare("items_en", {a: "A"}, files.items_en));
  assert.throws(() => prepare("items", {items: {bad: {}}}));
  delete raw.items;
  await assert.rejects(download(files, request));
  assert.equal(first().name, "Test");
  assert.equal(clean({playerLevel: true}).playerLevel, 15);
  assert.equal(language("ko", "en", "en"), "ko");
  assert.deepEqual(clean({recent: ["a", "b", "a", 1]}).recent, ["a", "b"]);
  const broken = new Map([["modbench:settings", "{"]]);
  const prefs = preferences(() => ({getItem: k => broken.get(k) ?? null, setItem: (k, v) => broken.set(k, v)}), fn => fn());
  await prefs.ready;
  assert.equal(prefs.problem, "recovered");
  assert.ok([...broken.values()].includes("{"));
  const blocked = preferences(() => { throw new Error(); });
  await blocked.update(() => ({playerLevel: 4}));
  assert.equal(blocked.value.playerLevel, 4);
  assert.equal(blocked.problem, "unsaved");
  await storageChecks();
  await recommendationChecks();
  console.log("OK: offline");
}

async function recommendationChecks() {
  // 동점이면 먼저 본 부품, 같은 점수의 현재 조립이 있으면 현재 조립이 먼저다.
  const part = {ergo: 0.125, recoil: -0.125, price: {price: 10}, buy: "trader",
    categories: [], conflicts: {items: [], categories: [], slots: []}, slots: []};
  const detail = {
    gun: {id: "g", ergo: 30, recoilV: 500, recoilH: 800, slots: [
      {id: "s", required: true, allowed: ["z", "a"]}, {id: "mag", allowed: ["m"]},
    ]},
    parts: {a: part, z: part, m: {...part, capacity: 1, buy: "locked", price: null}},
  };
  const current = {"g/s": "a", "g/mag": "m"};
  assert.deepEqual(front_2d(detail), [[30.1, 500]]);
  assert.equal(recommend(detail).candidates[0].build["g/s"], "z");
  const answer = recommend(detail, {current});
  assert.deepEqual(answer.candidates.map(c => c.goal), ["cheap", "recoil", "ergo"]);
  for (const c of answer.candidates) {
    assert.deepEqual(c.build, current);
    assert.equal(c.unknownPrices, 2);
    assert.equal(c.price, 10);
  }
  assert.equal(recommend(detail, {budget: 9}).candidates[0].goal, "closest");
  assert.equal(recommend(detail, {current}, -1).exact, false);
  assert.deepEqual(front_2d(detail, {}, -1), []);

  const check = (body, range = false) => validate(body, range, id => id === "g" && detail,
    (_, status = 400) => new Error(String(status)));
  const many = Object.fromEntries(Array.from({length: 301}, (_, i) => [i, "a"]));
  for (const data of [{gun: ""}, {gun: "x".repeat(65)}, {onlyBuyable: 0}, {locks: null}, {locks: []},
    {locks: many}, {current: many}, {current: {x: null}}, {locks: {x: "a".repeat(65)}},
    {current: {["x".repeat(2001)]: "a"}}, {budget: true}, {budget: 1e10 + 1}, {recoilMax: -1},
    {recoilMax: Infinity}, {ergoMin: NaN}, {ergoMin: -1001}, {ergoMin: "0"}]) {
    assert.throws(() => check({gun: "g", ...data}), /400/);
  }
  assert.throws(() => check({gun: "missing"}), /404/);
  assert.equal(check({gun: "g", locks: {x: null}, current, ergoMin: -1000, recoilMax: 100000, budget: 1e10}), detail);
  assert.equal(check({gun: "g", budget: false}, true), detail);

  // 작업 교체·닫기·뒤늦은 응답·시작 실패가 다음 계산을 방해하지 않는지 확인한다.
  const workers = [], original = globalThis.Worker;
  try {
    globalThis.Worker = class {
      constructor() { workers.push(this); }
      postMessage() {}
      terminate() { this.closed = true; }
    };
    const first = calculate(detail, {}, false), second = calculate(detail, {}, true);
    await assert.rejects(first);
    assert.ok(workers[0].closed);
    workers[0].onmessage({data: {result: answer}});
    workers[1].onmessage({data: {result: {front: []}}});
    assert.deepEqual(await second, {front: []});
    const closed = calculate(detail, {}, true);
    stopCalculation();
    await assert.rejects(closed);
    const failed = calculate(detail, {}, true);
    workers.at(-1).onmessage({data: {failed: true}});
    await assert.rejects(failed);
    assert.ok(workers.every(w => w.closed));
    globalThis.Worker = undefined;
    await assert.rejects(calculate(detail, {}, false));
  } finally {
    globalThis.Worker = original;
  }
}

async function storageChecks() {
  const key = "modbench:settings";
  const old = {playerLevel: 21, favorites: ["a"], recent: ["b"], lang: "ko", extra: 1};
  const data = new Map([[key, JSON.stringify(old)]]);
  let pending = Promise.resolve(), blocked = false;
  const lock = fn => {
    const result = pending.then(fn);
    pending = result.catch(() => {});
    return result;
  };
  const store = () => ({
    getItem: k => data.get(k) ?? null,
    setItem(k, v) {
      if (blocked) throw new Error();
      data.set(k, v);
    },
  });
  const a = preferences(store, lock), b = preferences(store, lock);
  const entry = {name: "A", gun: "a", code: "MB1-test"};
  const write = (tab, body, original, remove = false) =>
    tab.update(s => changeBuild(s, body, remove, original), true);
  const [first, second] = await Promise.all([write(a, entry), write(b, entry)]);
  assert.equal(second.builds.length, 2);
  for (const [k, v] of Object.entries(old)) assert.deepEqual(JSON.parse(data.get(key))[k], v);
  const original = first.builds[0];
  await write(b, {...original, name: "B"}, original);
  await assert.rejects(write(a, original, original), /conflict/);
  await assert.rejects(write(a, original, original, true), /conflict/);
  const before = data.get(key);
  blocked = true;
  await assert.rejects(write(a, entry), /unsaved/);
  await a.update(() => ({playerLevel: 23}));
  await a.update(() => ({favorites: ["b"]}));
  assert.equal(a.value.playerLevel, 23);
  assert.equal(data.get(key), before);
  blocked = false;
  await write(b, entry);
  assert.equal((await a.update(() => ({partFavorites: ["p"]}))).builds.length, 3);
  assert.equal(JSON.parse(data.get(key)).playerLevel, 23);
  const limits = {maxPlayerLevel: 40, traders: [{id: "s", maxLevel: 3}]};
  await a.update(() => ({mode: "season", setupModes: ["season", "pve"]}));
  await a.update(levelChange("season", {playerLevel: 33, traders: {s: 2}}, limits));
  await b.update(() => ({mode: "pvp"}));
  assert.equal(clean(b.value).playerLevel, 15);
  blocked = true;
  await b.update(levelChange("pvp", {playerLevel: 17, traders: {s: 3}}, limits));
  blocked = false;
  await a.update(levelChange("season", {playerLevel: 41, traders: {s: 4, other: 1}}, limits));
  const saved = await b.update(() => ({lastSeenVersion: "0.2.0"}));
  assert.equal(clean(saved).playerLevel, 17);
  assert.deepEqual(clean(saved).traders, {s: 3});
  assert.deepEqual(saved.modeLevels.season, {playerLevel: 33, traders: {s: 2}});
  assert.deepEqual(saved.setupModes, ["pve", "season"]);
  assert.equal(clean({...saved, mode: "pve"}).playerLevel, 23);
  assert.equal(clean({...saved, mode: "season"}).playerLevel, 33);
  assert.equal(clean({...saved, mode: "bad"}).mode, "pve");
  assert.equal(clean(saved).lastSeenVersion, "0.2.0");
  assert.equal("modeLevels" in clean(saved), false);
  assert.equal(preferences(store, lock).problem, "");
  // 다른 탭에서 저장한 조립을 다시 읽고 파일에는 지정된 네 칸만 담는다.
  await write(b, entry);
  await b.update(() => ({favorites: ["b", "c"], partFavorites: ["p", "q"]}));
  const exported = exportBuilds(await a.update(null, true));
  const file = JSON.parse(exported);
  assert.deepEqual(Object.keys(file), ["program", "version", "builds", "favorites", "partFavorites"]);
  assert.deepEqual(file.favorites, ["b", "c"]);
  assert.deepEqual(file.partFavorites, ["p", "q"]);
  for (const build of file.builds) assert.deepEqual(Object.keys(build), ["name", "gun", "code", "saved"]);
  const imported = parseBuilds(exported);
  assert.deepEqual(parseBuilds(JSON.stringify({program: file.program, version: file.version, builds: file.builds})),
    {...imported, favorites: [], partFavorites: []});
  await b.update(() => ({favorites: ["d", "b"], partFavorites: ["r", "p"]}));
  const latest = await write(b, entry);
  const joined = await a.update(user => appendBuilds(user, imported), true);
  assert.deepEqual(joined.builds.slice(0, latest.builds.length), latest.builds);
  assert.deepEqual(JSON.parse(exportBuilds({...joined, builds: joined.builds.slice(latest.builds.length)})).builds, imported.builds);
  assert.deepEqual(joined.favorites, ["d", "b", "c"]);
  assert.deepEqual(joined.partFavorites, ["r", "p", "q"]);
  assert.equal(new Set(joined.builds.map(build => build.id)).size, joined.builds.length);
  const again = await a.update(user => appendBuilds(user, imported), true);
  assert.equal(again.builds.length, joined.builds.length + imported.builds.length);
  assert.deepEqual(again.favorites, joined.favorites);
  assert.deepEqual(again.partFavorites, joined.partFavorites);
  const onlyFavorites = parseBuilds(exportBuilds({builds: [], favorites: ["new", "new"], partFavorites: ["newPart"]}));
  assert.ok(hasFileData(onlyFavorites));
  const favoriteOnly = await a.update(user => appendBuilds(user, onlyFavorites), true);
  assert.deepEqual(favoriteOnly.builds, again.builds);
  assert.deepEqual(favoriteOnly.favorites, [...again.favorites, "new"]);
  assert.deepEqual(favoriteOnly.partFavorites, [...again.partFavorites, "newPart"]);
  const onlyParts = parseBuilds(exportBuilds({builds: [], favorites: [], partFavorites: ["onlyPart"]}));
  assert.ok(hasFileData(onlyParts));
  const onlyGuns = parseBuilds(exportBuilds({builds: [], favorites: ["onlyGun"], partFavorites: []}));
  assert.ok(hasFileData(onlyGuns));
  assert.equal(hasFileData({builds: [], favorites: [], partFavorites: []}), false);
  const unchanged = data.get(key);
  for (const invalid of ["{", JSON.stringify({...file, program: "other"}), JSON.stringify({...file, version: 2}),
    JSON.stringify({...file, builds: [], favorites: [], partFavorites: []}),
    JSON.stringify({...file, builds: Array(BUILDS_MAX + 1).fill(imported.builds[0])}),
    JSON.stringify({...file, builds: [...imported.builds, {name: "bad"}]}),
    JSON.stringify({...file, builds: [{...imported.builds[0], saved: "1"}]}),
    ...["favorites", "partFavorites"].flatMap(key => [null, {}, "a", [""], [1], ["a".repeat(65)]]
      .map(value => JSON.stringify({...file, [key]: value})))]) {
    assert.throws(() => parseBuilds(invalid));
    assert.equal(data.get(key), unchanged);
  }
  blocked = true;
  await assert.rejects(a.update(user => appendBuilds(user, imported), true), /unsaved/);
  assert.equal(data.get(key), unchanged);
  blocked = false;
  for (const [field, max, error] of [["favorites", FAVORITES_MAX, /favoritesFull/],
    ["partFavorites", PART_FAVORITES_MAX, /partFavoritesFull/]]) {
    const ids = Array.from({length: max}, (_, i) => `id${i}`);
    data.set(key, JSON.stringify({[field]: ids}));
    const before = data.get(key);
    await assert.rejects(a.update(user => appendBuilds(user, imported), true), error);
    assert.equal(data.get(key), before);
    const exact = await a.update(user => appendBuilds(user, {...imported, [field]: [ids[0]]}), true);
    assert.deepEqual(exact[field], ids);
  }
  const many = Array.from({length: BUILDS_MAX}, (_, i) => ({...entry, id: i.toString(16), saved: 1}));
  data.set(key, JSON.stringify({builds: many.slice(1)}));
  const almostFull = data.get(key);
  await assert.rejects(a.update(user => appendBuilds(user, imported), true), /full/);
  assert.equal(data.get(key), almostFull);
  assert.equal((await a.update(user => appendBuilds(user, {...imported, builds: imported.builds.slice(0, 1)}), true)).builds.length, BUILDS_MAX);
  data.set(key, JSON.stringify({builds: many}));
  const fullBefore = data.get(key);
  await assert.rejects(a.update(user => appendBuilds(user, imported), true), /full/);
  assert.equal(data.get(key), fullBefore);
  await assert.rejects(write(a, entry), /full/);
  const full = await write(a, {...many[3], name: "B"}, many[3]);
  assert.equal(full.builds.length, BUILDS_MAX);
  assert.equal(full.builds[0].name, "B");
  assert.equal((await write(a, full.builds[0], full.builds[0], true)).builds.length, BUILDS_MAX - 1);
  const damaged = JSON.stringify({builds: [original, {code: "bad"}]});
  data.set(key, damaged);
  blocked = true;
  await assert.rejects(write(a, entry), /unsaved/);
  assert.equal(data.get(key), damaged);
  blocked = false;
  assert.equal((await write(a, entry)).builds.length, 2);
  assert.ok([...data.values()].includes(damaged));
}

// 화면 등록에 필요한 빈 요소만 제공하고 조립·공유 함수는 윈도 앱 파일 전체에서 그대로 실행한다.
function screen() {
  const ctx = createContext({TextEncoder, TextDecoder, btoa, atob, el: () => ({}), $: () => ({}),
    document: {body: {append() {}}}, window: {addEventListener() {}}});
  for (const file of ["builder.js", "builds.js"]) {
    runInContext(readFileSync(new URL("../app/static/" + file, import.meta.url), "utf8"), ctx, {filename: file});
  }
  const builder = runInContext("builder", ctx);
  return {
    codes(detail) {
      builder.data = detail;
      builder.build = ctx.fillDefault();
      const result = [ctx.buildCode()];
      const rows = ctx.treeRows(builder.build);
      for (const row of rows) {
        const part = row.slot.allowed.find(id => id !== row.partId && !ctx.conflictWith(row.path, detail.parts[id]));
        if (!part) continue;
        builder.build = ctx.withPart(row.path, part);
        return [...result, ctx.buildCode()];
      }
      const filled = rows.find(row => row.partId);
      if (filled) {
        builder.build = ctx.withPart(filled.path, null);
        result.push(ctx.buildCode());
      }
      return result;
    },
    accepts(code) {
      const read = ctx.readCode(code);
      return read && read.gun === builder.data.gun.id && !ctx.applyEntries(read.entries) && ctx.buildCode() === code;
    },
  };
}

async function compare(files) {
  const desktop = screen(), web = screen();
  let detail;
  for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
    const [request, expected] = JSON.parse(line);
    const result = {errors: []};
    let actual;
    if (request.entries) {
      actual = {entries: request.entries.map(validBuild), users: request.users.map(clean)};
    } else if (request.case) {
      const args = [files, corrections, request.settings, request.lang, new Set(request.quests)];
      const home = guns(...args);
      actual = {...home, prices: home.guns.map(g => bestPrice(g.routes))};
      detail = gunDetails(...args);
    } else {
      actual = detail(request.gun);
      if (actual && expected) {
        if (!isDeepStrictEqual(Object.keys(expected.parts), Object.keys(actual.parts))) result.errors.push("parts order");
        const left = desktop.codes(expected), right = web.codes(actual);
        if (left.length === 1 && expected.gun.slots.some(s => s.allowed.length)) result.errors.push("no modified build");
        if (!isDeepStrictEqual(left, right)) result.errors.push("share codes");
        for (let i = 0; i < left.length; i++) {
          if (!web.accepts(left[i]) || !desktop.accepts(right[i])) result.errors.push("share import " + i);
        }
        result.shares = left.length;
        result.changed = left.length - 1;
      }
    }
    if (!isDeepStrictEqual(actual, expected)) result.actual = actual;
    process.stdout.write(JSON.stringify(result) + "\n");
  }
}

const [, , arg, dest] = process.argv;
if (!arg) await offline();
else if (arg === "--fixture") {
  const raw = fixture();
  raw.items.items.b.containsItems = [{item: {id: "d".repeat(24)}}, {item: "e".repeat(24)}];
  for (const [name, data] of Object.entries(raw)) writeFileSync(join(dest, name + ".json"), JSON.stringify({data}));
} else {
  await compare(fromFolder(arg));
}
