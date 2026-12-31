// 윈도 화면 스크립트가 등록한 시작 처리보다 먼저 서버 호출과 웹에서 빠지는 기능을 연결한다.
import {modeCaches} from "./cache.mjs";
import {guns, gunDetails, maxLevel, userLevels} from "./catalog.mjs";
import {preferences, language, validId, changeBuild, clean, levelChange, MODES, BUILDS_MAX,
  BUILDS_FILE_MAX, FAVORITES_MAX, PART_FAVORITES_MAX, hasFileData, exportBuilds, parseBuilds, appendBuilds} from "./settings.mjs";
import {calculate, stopCalculation, validate} from "./recommend-request.mjs";
import {questSource} from "./quest-source.mjs";

const page = JSON.parse($("page-data").textContent);
const prefs = preferences();
const browserLang = language(null, null, navigator.language);
let query = new URLSearchParams(location.search).get("lang");
// 웹 안의 이동은 현재 기록만 바꾼다. 기존 화면 전환과 추천 닫기 처리에도 알린다.
window.setRouteHash = hash => {
  const url = new URL(location.href);
  url.hash = hash;
  if (url.hash === location.hash) return;
  const oldURL = location.href;
  history.replaceState(history.state, "", url);
  window.dispatchEvent(new HashChangeEvent("hashchange", {oldURL, newURL: url.href}));
};
window.QUINNI = {
  empty: page.base + "static/quinni/quinni-empty.png",
  error: page.base + "static/quinni/quinni-error.png",
  avatar: page.base + "static/quinni/quinni-avatar.png",
  thumbs: page.base + "static/quinni/quinni-thumbs.png",
};

// 빌드 때 남긴 사전 이름표만 채운다. 게임 데이터는 이 과정에 넣지 않는다.
const labels = [];
function bind(node, field) {
  const template = node[field];
  if (template.includes("[[")) labels.push(() => {
    node[field] = template.replace(/\[\[([\w.]+)\]\]/g, (_, key) => t(key));
  });
}
for (const node of document.body.querySelectorAll("*:not(script)")) {
  for (const attr of node.attributes) bind(attr, "value");
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) bind(child, "data");
  }
}

function link(key, href, cls = "") {
  const a = el("a", cls, t(key));
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function applyLanguage() {
  window.LANG = language(query, prefs.value.lang, navigator.language);
  window.I18N = page.dictionaries[window.LANG];
  document.documentElement.lang = window.LANG;
  document.title = t("app.title");
  for (const fill of labels) fill();
  renderAlertLinks();
  document.querySelector(".databar .notice").replaceChildren(t("footer.notice"), " · ",
    link("web.data", "https://tarkov.dev/"), " · ", link("web.wiki", "https://escapefromtarkov.fandom.com/"), " ",
    link("web.license", "https://creativecommons.org/licenses/by-nc-sa/3.0/"));
}

// 목록을 그렸을 때와 조립을 열었을 때의 원본은 따로 기억한다.
// 최근 본 총이나 레벨을 저장하면서 다른 탭의 새 값이 들어올 수 있다.
let displayed = [], editing, saveFile;
const drawBuilds = window.renderBuilds, openShared = window.openSharedBuild;
window.renderBuilds = () => {
  displayed = state.data?.settings.builds || [];
  drawBuilds();
  saveFile = dialogButton(t("web.exportBuilds"), "chip btn", downloadBuilds);
  saveFile.disabled = !hasFileData(prefs.value);
  const input = el("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.hidden = true;
  input.onchange = () => {
    const file = input.files[0];
    input.value = "";
    if (file) importBuilds(file);
  };
  const importFile = dialogButton(t("web.importBuilds"), "chip btn", () => input.click());
  // 버튼 셋은 한 묶음으로 오른쪽에 둬 하나만 다음 줄로 밀리지 않게 한다.
  const tools = el("span", "build-tools");
  tools.append(saveFile, importFile, $("builds").lastElementChild, input);
  $("builds").append(tools);
};

async function syncBuilds() {
  // 이미 누른 삭제 버튼이 기억한 원본은 해당 저장 처리가 끝날 때까지 유지한다.
  while (pendingSaves) await saveQueue;
  const {builds, favorites, partFavorites} = prefs.value;
  const differs = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  if (state.data) {
    const settings = state.data.settings;
    const redrawGuns = differs(settings.favorites, favorites);
    Object.assign(settings, {builds, favorites, partFavorites});
    if (differs(displayed, builds)) renderBuilds();
    if (redrawGuns) { renderTypes(); renderGrid(); }
  }
  if (builder.data && differs(builder.data.settings.partFavorites, partFavorites)) {
    builder.data.settings.partFavorites = partFavorites;
    renderPick();
  }
  if (saveFile) saveFile.disabled = !hasFileData(prefs.value);
}

// 같은 탭에서 별을 눌러도 파일 저장 버튼과 다른 화면의 별을 맞춘다.
const toggleGunStar = window.toggleFavorite, togglePartStar = window.togglePartFavorite;
window.toggleFavorite = (id, on) => { toggleGunStar(id, on); syncBuilds(); };
window.togglePartFavorite = (id, on) => { togglePartStar(id, on); syncBuilds(); };

async function downloadBuilds() {
  try {
    while (pendingSaves) await saveQueue;
    await prefs.update(null, true);
    await syncBuilds();
    if (!hasFileData(prefs.value)) return alert(t("web.emptyFile"));
    const blob = new Blob([exportBuilds(prefs.value)], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const link = el("a");
    link.href = url;
    link.download = `modbench-builds-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    alert(t("web.exportFailed"));
  }
}

async function importBuilds(file) {
  try {
    if (file.size > BUILDS_FILE_MAX) throw new Error("largeFile");
    const imported = parseBuilds(await file.text());
    while (pendingSaves) await saveQueue;
    let counts;
    await prefs.update(user => {
      const merged = appendBuilds(user, imported);
      counts = {n: imported.builds.length, guns: merged.favorites.length - user.favorites.length,
        parts: merged.partFavorites.length - user.partFavorites.length};
      return merged;
    }, true);
    await syncBuilds();
    alert(t("web.importedBuilds", counts));
  } catch (error) {
    const keys = {invalidFile: "web.invalidFile", emptyFile: "web.emptyFile", largeFile: "web.largeFile",
      full: "web.importFull", favoritesFull: "web.favoritesFull", partFavoritesFull: "web.partFavoritesFull",
      unsaved: "web.importSaveFailed"};
    alert(t(keys[error.message] || "web.importFailed", {n: BUILDS_MAX, guns: FAVORITES_MAX, parts: PART_FAVORITES_MAX}));
  }
}

// 다른 탭에서 조립이나 즐겨찾기를 바꿔도 화면을 맞춘다.
window.addEventListener("storage", async event => {
  if (event.key !== "modbench:settings" && event.key !== null) return;
  try {
    await prefs.update(null, true);
    await syncBuilds();
  } catch { /* 파일 버튼을 누르면 읽기 실패 안내를 보여 준다. */ }
});
window.openSharedBuild = (read, saved) => {
  editing = saved && displayed.find(b => b.id === saved.id);
  openShared(read, saved);
};

// 탭에서 선택한 모드는 다른 탭이 설정을 저장해도 바뀌지 않는다.
const caches = modeCaches();
let active = {mode: prefs.value.mode, ...caches(prefs.value.mode)};
const currentUser = () => ({...prefs.value, mode: active.mode});
state.mode = active.mode;
const quests = questSource(() => {
  const q = quests.status;
  pollAlerts();
  showQuests(q);
  if (state.data && state.questRev !== q.rev) {
    closeRecommendation();
    hideRoutePop();
    loadHome();
  }
}, active.mode);
function status() {
  const {ready, checked, problem, partial, updating, revision, memory} = active.cache.status;
  const messages = [];
  if (updating) messages.push(t("data.updating"));
  else if (!ready) messages.push(t("data.noData", {error: problem || t("common.unknownError")}));
  else {
    if (problem) messages.push(t(partial ? "web.partial" : "web.failed", {files: problem}));
    if (checked) messages.push(t("web.checked", {time: new Date(checked).toLocaleString(window.LANG)}));
  }
  if (memory) messages.push(t("web.memory"));
  if (prefs.problem) messages.push(t("web." + prefs.problem));
  return {
    message: messages.join(" · "), failed: !!(problem || memory || prefs.problem),
    updating, revision, quests: quests.status,
  };
}

// 타이머와 수동 새로고침이 겹쳐도 한 번만 받는다. 저장본이 있으면 기다리지 않는다.
async function startData(context) {
  const {cache, restored} = context;
  await Promise.all([restored, prefs.ready]);
  if (context !== active) return;
  if (cache.status.ready) {
    // 저장본을 그린 뒤에만 갱신한다. 갱신 중인 상태로 버튼이 남지 않게 완료 처리도 같이 한다.
    setTimeout(() => { if (context === active) pollData(); }, 0);
  } else {
    const update = cache.refresh();
    showData(status());
    await update;
  }
  if (context === active) pollAlerts();
}

async function ready() {
  // 전환 중 시작된 주소 열기 등도 현재 탭의 마지막 선택만 사용한다.
  let context;
  do {
    context = active;
    await (context.initial ??= startData(context));
  } while (context !== active);
  return context.cache;
}

async function refresh(force) {
  const context = active;
  const cache = await ready();
  if (context !== active || context.refreshing) return;
  // 다른 모드에서 이미 시작한 같은 원본의 요청이라도 현재 화면에서 완료 처리를 맡는다.
  const update = cache.refresh(force);
  if (!cache.status.updating) return;
  context.refreshing = true;
  showData(status());
  await update;
  context.refreshing = false;
  if (context !== active) return;
  showData(status());
  pollAlerts();
  if (!cache.status.ready || cache.status.revision !== state.revision) await loadHome();
}
window.pollData = () => refresh(false);
$("refreshBtn").onclick = () => refresh(true);

// 자동·수동 갱신 모두 조립을 유지한다. 첫 다운로드가 실패한 주소는 자료가 생기면 다시 연다.
const loadList = window.loadHome;
window.loadHome = async () => {
  const context = active;
  await ready();
  if (context !== active) return;
  const previous = state.revision;
  const previousQuests = state.questRev;
  await loadList();
  if (!state.data || modeSwitching || $("build").hidden) return;
  if (!builder.data) route();
  else if (previous !== state.revision || previousQuests !== state.questRev) await builderRefresh();
};

// 갱신으로 낀 부품이나 그 자리가 사라진 경우, 이전 조립을 비우거나 새 자료와 섞지 않는다.
function fitsCurrentBuild(detail) {
  for (const [path, part] of Object.entries(builder.build)) {
    const slash = path.lastIndexOf("/");
    const parent = path.slice(0, slash);
    const holder = parent === detail.gun.id ? detail.gun : detail.parts[builder.build[parent]];
    const slot = holder?.slots.find(s => s.id === path.slice(slash + 1));
    if (!slot?.allowed.includes(part) || !detail.parts[part]) return false;
  }
  return true;
}

function failure(message = t("common.unknownError"), status = 400) {
  return Object.assign(new Error(message), {status, json: {error: message}, fromServer: true});
}

const dialog = $("recDialog");
dialog.addEventListener("close", () => {
  if (dialog.open) return; // 닫기 이벤트보다 먼저 다시 연 경우
  rec.ticket++;
  stopCalculation();
});

// close 이벤트는 한 박자 늦게 온다. 그 사이에 옛 계산이 끝나도 반영되지 않게 먼저 끊는다.
function closeRecommendation() {
  if (!dialog.open) return;
  rec.ticket++;
  stopCalculation();
  dialog.close();
}
window.addEventListener("hashchange", closeRecommendation);

// mode.js가 저장 대기와 조립 복원을 맡는다. 기존 조립의 부품만 보존하고 옛 가격·레벨은 숨긴다.
const selectMode = window.switchMode;
window.switchMode = async mode => {
  if (modeSwitching || mode === active.mode || !MODES.includes(mode)) return;
  closeRecommendation();
  toggleAlerts(false);
  $("build").inert = $("home").inert = true;
  try {
    await selectMode(mode);
  } finally {
    $("build").inert = $("home").inert = false;
  }
};

async function changeMode(mode) {
  if (!MODES.includes(mode)) throw failure();
  await prefs.update(() => ({mode}));
  active = {mode, ...caches(mode)};
  state.mode = mode;
  state.data = state.revision = null;
  builder.loading++;
  for (const id of ["recent", "builds", "types", "count", "bTitle"]) $(id).replaceChildren();
  $("bSavedName").hidden = $("bBody").hidden = true;
  $("bMsg").textContent = t("common.loading");
  quests.changeMode(mode);
  renderModeSwitch();
  if ($("settings").open) renderSettings();
  return {ok: true, mode};
}

async function requestRecommendation(body, range) {
  stopCalculation();
  const {cache} = active;
  const detail = validate(body, range, id => builder.data?.gun.id === id ? builder.data :
    cache.status.ready && gunDetails(cache.files, page.corrections, currentUser(), window.LANG, quests.done)(id), failure);
  if (range && dialog.open) {
    // 구매 조건을 바꾼 뒤 이전 결과를 적용하거나 옛 막대로 다시 요청하지 못하게 한다.
    rec.results = null;
    $("recBody").replaceChildren(el("p", "note", t("rec.loadingRange")));
  }
  try {
    return await calculate(detail, body, range);
  } catch {
    throw failure(t("web.recommendFailed"), 503);
  }
}

async function save(change, build = false) {
  try {
    await prefs.update(change, build);
    const user = clean(currentUser());
    return state.data ? userLevels(user, state.data.traders, state.data.maxPlayerLevel) : user;
  } catch (error) {
    if (error.message === "full") throw failure(t("builds.full", {n: BUILDS_MAX}), 409);
    if (error.message === "conflict") throw failure(t("web.conflict"), 409);
    if (error.message === "unsaved") throw failure(t("web.saveFailed"), 503);
    throw failure();
  } finally {
    pollAlerts();
    showData(status());
    if (prefs.problem) showSettingsError(t("web." + prefs.problem));
  }
}

window.renderQuestState = () => {
  const q = quests.status;
  $("questPermission").hidden = !(quests.picker && q.permission);
  $("questAllow").onclick = quests.allow;
  const keys = {ok: "web.connected", reading: "quests.reading",
    noFolder: "quests.badFolder", error: q.permission ? "web.permission" : "quests.error"};
  const bad = q.state === "error" || q.state === "noFolder";
  // 처음 설정 창과 설정 '내 진행'에 같은 상자가 있어 둘 다 고친다.
  for (const box of document.querySelectorAll(".folder-box")) {
    const line = box.querySelector(".q-state");
    line.hidden = q.state === "unset";
    line.className = "q-state" + (bad ? " warn" : q.state === "ok" ? " ok" : "");
    line.textContent = keys[q.state] ? t(keys[q.state], {n: q.done}) : "";
    if (q.done && bad) line.textContent += " " + t("web.previous", {n: q.done});
    const actions = box.querySelector(".set-actions");
    actions.replaceChildren();
    const button = (key, click) => {
      const node = el("button", "btn", t("web." + key));
      node.type = "button";
      node.onclick = click;
      actions.append(node);
    };
    if (q.permission) button("allow", quests.allow);
    if (q.state !== "reading") button(quests.picker ? "chooseGame" : "chooseLogs", quests.choose);
    if (quests.canForget) button("forget", quests.forget);
    const warning = box.querySelector(".set-result");
    warning.hidden = !q.warning;
    warning.textContent = q.warning ? t("web." + q.warning) : "";
  }
};

// 게임의 보통 설치 위치. 폴더 고르기 창의 주소 칸에 붙여 넣게 한다.
const GAME_PATH = "C:\\Battlestate Games\\Escape from Tarkov";

// 폴더 고르기 창이 없는 브라우저(input 방식)는 고른 폴더를 통째로 훑으므로 Logs 까지 안내한다.
function folderBox() {
  const path = quests.picker ? GAME_PATH : GAME_PATH + "\\Logs";
  const box = el("div", "folder-box"), row = el("div", "path-row"), msg = el("span", "set-help");
  const copy = el("button", "btn", t("web.copyPath"));
  copy.type = "button";
  msg.setAttribute("role", "status");
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(path);
      msg.textContent = t("web.pathCopied");
    } catch {
      msg.textContent = t("web.pathCopyFailed");
    }
  };
  row.append(el("code", "", path), copy, msg);
  const line = el("p", "q-state"), warning = el("p", "set-result bad");
  line.setAttribute("role", "status");
  box.append(el("h3", "", t("web.folderTitle")),
    el("p", "set-help", t("web.questHint", {mode: t(MODE_NAMES[active.mode])})),
    el("p", "set-help", t(quests.picker ? "web.pathSteps" : "web.pathStepsInput")), row,
    el("p", "set-help", t(quests.picker ? "web.pickHint" : "web.inputHint")),
    el("div", "set-actions"), line, warning);
  if (quests.picker) box.insertBefore(el("p", "set-help", t("web.visitPermission")), box.querySelector(".set-actions"));
  return box;
}

const renderSetupLevels = window.renderSetup;
window.renderSetup = () => {
  renderSetupLevels();
  $("setupBody").lastElementChild.before(folderBox());
  renderQuestState();
};

window.renderProgressTab = () => {
  const target = $("setProgress");
  // 총 목록을 받지 못한 상태에서도 기억한 폴더를 잊을 수 있다.
  const levels = state.data ? setSection(t("levels.title"), t("levels.note")) :
    el("p", "note", active.cache.status.problem ? status().message : t("common.loading"));
  if (state.data) levels.append(levelGrid());
  const logs = el("div", "set-item");
  logs.append(folderBox());
  target.replaceChildren(levels, logs);
  renderQuestState();
  if (prefs.problem) target.prepend(el("p", "set-result bad set-error", t("web." + prefs.problem)));
};

function news() {
  const {lastSeenVersion: seen, setupModes} = prefs.value;
  const notes = page.notes[window.LANG];
  const versions = notes.filter(entry => {
    if (!seen) return setupModes.length && entry.version === page.plain;
    const old = seen.split(".").map(Number), next = entry.version.split(".").map(Number);
    for (let i = 0; i < Math.min(next.length, old.length); i++) {
      if (next[i] !== old[i]) return next[i] > old[i];
    }
    return next.length > old.length;
  });
  return {version: page.plain, show: !!versions.length, versions, history: notes.slice(0, 5)};
}

window.api = async (path, body) => {
  if (path.startsWith("/api/gun/")) {
    const id = path.slice("/api/gun/".length);
    if (!builder.data) $("bSavedName").hidden = true;
    if (!/^[\p{L}\p{N}]{1,64}$/u.test(id)) throw failure(undefined, 404);
    const cache = await ready();
    if (!cache.status.ready) throw failure(status().message, 503);
    const detail = gunDetails(cache.files, page.corrections, currentUser(), window.LANG, quests.done)(id);
    if (!detail) throw failure(t("build.notFound"), 404);
    if (builder.data?.gun.id === id && !fitsCurrentBuild(detail)) {
      throw failure(t(builder.data.settings.mode !== active.mode ? "web.incompatible" : "web.changedParts"), 409);
    }
    // 자료가 교체되면 이전 부품 목록으로 계산한 후보를 적용할 수 없게 한다.
    closeRecommendation();
    return {...detail, quests: quests.status, maxPlayerLevel: maxLevel(cache.files), data: status()};
  }
  switch (path) {
    case "/api/recommend":
    case "/api/recommend/range":
      return requestRecommendation(body, path.endsWith("/range"));
    case "/api/home": {
      const cache = await ready();
      const data = status();
      if (!cache.status.ready) {
        if ($("settings").open && settingsTab === "progress") renderProgressTab();
        throw Object.assign(new Error(data.message), {json: {data}});
      }
      const home = guns(cache.files, page.corrections, currentUser(), window.LANG, quests.done);
      return {...home, maxPlayerLevel: maxLevel(cache.files), data};
    }
    case "/api/mode":
      return changeMode(body?.mode);
    case "/api/data/refresh":
      await refresh(true);
      return status();
    case "/api/recent":
      if (!validId(body?.id)) throw failure();
      return save(s => ({recent: [body.id, ...s.recent]}));
    case "/api/favorite":
    case "/api/part-favorite": {
      if (!validId(body?.id) || typeof body.on !== "boolean") throw failure();
      const key = path === "/api/favorite" ? "favorites" : "partFavorites";
      return save(s => {
        const favorites = s[key].filter(id => id !== body.id);
        if (body.on) favorites.push(body.id);
        return {[key]: favorites};
      });
    }
    case "/api/builds":
    case "/api/builds/delete": {
      const remove = path.endsWith("/delete");
      const original = remove ? displayed.find(b => b.id === body?.id) : body?.id ? editing : undefined;
      const user = await save(s => changeBuild(s, body, remove, original), true);
      if (!remove) editing = user.builds[0];
      return user;
    }
    case "/api/settings": {
      if ("lang" in body) {
        if (!["", "ko", "en"].includes(body.lang)) throw failure();
        await save(() => ({lang: body.lang}));
        if (query !== null) {
          const url = new URL(location.href);
          url.searchParams.delete("lang");
          history.replaceState(null, "", url);
          query = null;
        }
        applyLanguage();
        await loadWhatsNew();
        await pollAlerts();
        aboutInfo = await api("/api/about");
        renderSettings();
        if (prefs.problem) showSettingsError(t("web." + prefs.problem));
        await loadHome();
        if (builder.data) await builderRefresh();
        return {ok: true};
      }
      if ("setupDone" in body) {
        const mode = body.setupDone;
        if (!MODES.includes(mode)) throw failure();
        return save(s => ({
          setupModes: [...s.setupModes, mode],
          lastSeenVersion: s.setupModes.length || s.lastSeenVersion ? s.lastSeenVersion : page.plain,
        }));
      }
      if (!state.data || (body.mode != null && body.mode !== active.mode)) {
        throw failure(t("modes.changedWhileSaving"), 409);
      }
      return save(levelChange(active.mode, body, state.data));
    }
    case "/api/whats-new":
      return news();
    case "/api/whats-new/seen":
      if (body?.version !== page.plain) throw failure();
      try {
        await prefs.update(() => ({lastSeenVersion: page.plain}), true);
      } finally {
        pollAlerts();
        showData(status());
      }
      return {version: page.plain, seen: true};
    case "/api/alerts":
      return webReport.alerts(active.cache.status, quests.status, prefs);
    case "/api/report/ack":
      webReport.ack(body?.upto);
      return {ok: true};
    case "/api/report-info":
      return {version: page.version, ...webReport.info()};
    case "/api/about":
      return {
        version: page.version, mode: active.mode, quests: quests.status.state,
        dataChecked: active.cache.status.checked / 1000,
        langs: ["ko", "en"].map(code => [code, t("web." + code)]), systemLang: browserLang,
        chosenLang: ["ko", "en"].includes(query) ? query : (["ko", "en"].includes(prefs.value.lang) ? prefs.value.lang : ""),
      };
    default:
      throw new Error(t("common.unknownError"));
  }
};

applyLanguage();
renderModeSwitch();
pollAlerts();
setInterval(pollAlerts, 5000);
document.body.hidden = false;
quests.start();
