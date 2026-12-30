// 표준 입력의 경우들을 같은 원본으로 계산. 인자가 없으면 인터넷 없이 작은 자료로 시험한다.
import assert from "node:assert/strict";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {FILES, OPTIONAL, VERSION, prepare, download} from "../web/data.mjs";
import {dataCache} from "../web/cache.mjs";
import {guns, bestPrice} from "../web/catalog.mjs";
import {clean, language, preferences} from "../web/settings.mjs";

const read = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
const corrections = read(new URL("../data/corrections.json", import.meta.url));

function fixture() {
  return {
    items: {
      items: {
        a: {id: "a", name: "a Name", shortName: "a ShortName", types: ["gun"], categories: ["cat"],
          properties: {defaultPreset: "b", ergonomics: 30, recoilVertical: 50, recoilHorizontal: 80,
            slots: [{filters: {allowedItems: ["m", "n"]}}]}},
        b: {id: "b", types: ["preset"], properties: {baseItem: "a", ergonomics: 2.675, recoilVertical: 3.125},
          buyFromTrader: [{trader: "s", minTraderLevel: 2, priceRUB: 20.5}, {trader: "s", taskUnlock: "q", priceRUB: 11}],
          minLevelForFlea: 16, avg24hPrice: 25},
        c: {id: "c", types: ["preset"], properties: {baseItem: "a"}, buyFromTrader: [{trader: "s", priceRUB: 50}]},
        m: {id: "m", types: ["mods"], recoilModifier: -5, ergonomicsModifier: -2},
        event: {id: "event", categories: ["eventCat"]},
      },
      itemCategories: {cat: {parent: "5422acb9af1c889c16000029", name: "cat Name"}, eventCat: {normalizedName: "quest-item"}},
      fleaMarket: {enabled: true, minPlayerLevel: 15}, playerLevels: Array(40).fill({}),
    },
    items_en: {"a Name": "Test\b", "a ShortName": "A", "cat Name": "Type", "m Name": "M"},
    items_ko: {"a Name": null, "a ShortName": "ㄱ"},
    traders: {s: {name: "S", normalizedName: "skier", levels: [{level: 1}, {level: 2, requiredPlayerLevel: 10}]}},
    traders_en: {S: "Shop"}, traders_ko: {S: null},
    tasks: {tasks: {q: {trader: "s", finishRewards: {items: [{item: "a"}, {item: "b"}]}}}},
    tasks_ko: {"q name": null}, tasks_en: {"q name": "Task"},
    barters: [{trader: "s", offeredItem: {item: "b"}, requiredItems: [{item: "event"}]},
      {trader: "s", offeredItem: {item: "c"}, requiredItems: [{item: "m", count: 2}]}],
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
  const corrected = guns(files, {
    presetParts: {items: [{item: "a", add: "m"}]},
    excludeBarters: {items: [{trader: "s", offered: "c", requires: ["m"]}]},
    raidSources: {items: [{item: "a", who: "who"}]},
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
  const prefs = preferences(() => ({getItem: k => broken.get(k) ?? null, setItem: (k, v) => broken.set(k, v)}));
  assert.equal(prefs.problem, "recovered");
  assert.ok([...broken.values()].includes("{"));
  const blocked = preferences(() => { throw new Error(); });
  blocked.update(() => ({playerLevel: 4}));
  assert.equal(blocked.value.playerLevel, 4);
  assert.equal(blocked.problem, "unsaved");
  console.log("OK: offline");
}

const [, , arg, dest] = process.argv;
if (!arg) await offline();
else if (arg === "--fixture") {
  for (const [name, data] of Object.entries(fixture())) writeFileSync(join(dest, name + ".json"), JSON.stringify({data}));
} else {
  const files = fromFolder(arg);
  const results = read(0).map(({settings, lang, quests}) => {
    const home = guns(files, corrections, settings, lang, new Set(quests));
    return {...home, prices: home.guns.map(g => bestPrice(g.routes))};
  });
  process.stdout.write(JSON.stringify(results));
}
