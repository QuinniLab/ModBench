// 윈도 화면 스크립트가 등록한 시작 처리보다 먼저 서버 호출과 웹에서 빠지는 기능을 연결한다.
import {dataCache} from "./cache.mjs";
import {guns, gunDetails, maxLevel, userLevels} from "./catalog.mjs";
import {preferences, language, validId, changeBuild, BUILDS_MAX} from "./settings.mjs";
import {calculate, stopCalculation, validate} from "./recommend-request.mjs";
import {questSource} from "./quest-source.mjs";

const page = JSON.parse($("page-data").textContent);
const prefs = preferences();
const browserLang = language(null, null, navigator.language);
let query = new URLSearchParams(location.search).get("lang");
window.QUINNI = {
  empty: page.base + "static/quinni/quinni-empty.png",
  error: page.base + "static/quinni/quinni-error.png",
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
  document.querySelector(".databar .notice").replaceChildren(t("footer.notice"), " · ",
    link("web.data", "https://tarkov.dev/"), " · ", link("web.wiki", "https://escapefromtarkov.fandom.com/"), " ",
    link("web.license", "https://creativecommons.org/licenses/by-nc-sa/3.0/"));
}
applyLanguage();
window.renderModeSwitch = window.toggleAlerts = window.pollAlerts = () => {};

// 목록을 그렸을 때와 조립을 열었을 때의 원본은 따로 기억한다.
// 최근 본 총이나 레벨을 저장하면서 다른 탭의 새 값이 들어올 수 있다.
let displayed = [], editing;
const drawBuilds = window.renderBuilds, openShared = window.openSharedBuild;
window.renderBuilds = () => {
  displayed = state.data?.settings.builds || [];
  drawBuilds();
};
window.openSharedBuild = (read, saved) => {
  editing = saved && displayed.find(b => b.id === saved.id);
  openShared(read, saved);
};

const cache = dataCache();
const restored = cache.restore();
const quests = questSource(() => {
  const q = quests.status;
  showQuests(q);
  if (state.data && state.questRev !== q.rev) {
    closeRecommendation();
    hideRoutePop();
    loadHome();
  }
});
let initial;
function status() {
  const {ready, checked, problem, partial, updating, revision, memory} = cache.status;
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
async function startData() {
  await Promise.all([restored, prefs.ready]);
  if (cache.status.ready) {
    // 저장본을 그린 뒤에만 갱신한다. 갱신 중인 상태로 버튼이 남지 않게 완료 처리도 같이 한다.
    setTimeout(pollData, 0);
  } else {
    const update = cache.refresh();
    showData(status());
    await update;
  }
}

window.pollData = async () => {
  await initial;
  if (cache.status.updating) return;
  const update = cache.refresh();
  if (!cache.status.updating) return;
  showData(status());
  await update;
  showData(status());
  if (cache.status.ready && cache.status.revision !== state.revision) await loadHome();
};

// 자동·수동 갱신 모두 조립을 유지한다. 첫 다운로드가 실패한 주소는 자료가 생기면 다시 연다.
const loadList = window.loadHome;
window.loadHome = async () => {
  const previous = state.revision;
  const previousQuests = state.questRev;
  await loadList();
  if (!state.data || $("build").hidden) return;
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

async function requestRecommendation(body, range) {
  stopCalculation();
  const detail = validate(body, range, id => builder.data?.gun.id === id ? builder.data :
    cache.status.ready && gunDetails(cache.files, page.corrections, prefs.value, window.LANG, quests.done)(id), failure);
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
    const user = await prefs.update(change, build);
    return state.data ? userLevels(user, state.data.traders, state.data.maxPlayerLevel) : user;
  } catch (error) {
    if (error.message === "full") throw failure(t("builds.full", {n: BUILDS_MAX}), 409);
    if (error.message === "conflict") throw failure(t("web.conflict"), 409);
    if (error.message === "unsaved") throw failure(t("web.saveFailed"), 503);
    throw failure();
  } finally {
    showData(status());
    if (prefs.problem) showSettingsError(t("web." + prefs.problem));
  }
}

window.renderQuestState = () => {
  const line = document.querySelector("#setProgress .q-state");
  if (!line) return;
  const q = quests.status;
  const keys = {unset: "web.noLogs", ok: "quests.done", reading: "quests.reading",
    noFolder: "quests.badFolder", error: q.permission ? "web.permission" : "quests.error"};
  const bad = q.state === "error" || q.state === "noFolder";
  line.className = "q-state" + (bad ? " warn" : q.state === "ok" ? " ok" : "");
  line.textContent = t(keys[q.state], {n: q.done});
  if (q.done && bad) line.textContent += " " + t("web.previous", {n: q.done});
  const actions = $("logActions");
  actions.replaceChildren();
  function button(key, click) {
    const node = el("button", "btn", t("web." + key));
    node.type = "button";
    node.onclick = click;
    actions.append(node);
  }
  if (q.permission) button("allow", quests.allow);
  if (q.state !== "reading") button(quests.picker ? "chooseGame" : "chooseLogs", quests.choose);
  if (quests.canForget) button("forget", quests.forget);
  const warning = $("logWarning");
  warning.hidden = !q.warning;
  warning.textContent = q.warning ? t("web." + q.warning) : "";
};

window.renderProgressTab = () => {
  const target = $("setProgress");
  // 총 목록을 받지 못한 상태에서도 기억한 폴더를 잊을 수 있다.
  const levels = state.data ? setSection(t("levels.title"), t("levels.note")) :
    el("p", "note", cache.status.problem ? status().message : t("common.loading"));
  if (state.data) levels.append(levelGrid());
  const logs = setSection(t("quests.title"), t("quests.hint"));
  const line = el("p", "q-state");
  line.setAttribute("role", "status");
  const actions = el("div", "set-actions"), warning = el("p", "set-result bad");
  actions.id = "logActions";
  warning.id = "logWarning";
  logs.append(line, el("p", "set-help", t(quests.picker ? "web.pickHint" : "web.inputHint")),
    el("p", "set-help", t("web.privacy")), actions, warning);
  target.replaceChildren(levels, logs);
  renderQuestState();
  if (prefs.problem) target.prepend(el("p", "set-result bad set-error", t("web." + prefs.problem)));
};

window.api = async (path, body) => {
  if (path.startsWith("/api/gun/")) {
    const id = path.slice("/api/gun/".length);
    if (!builder.data) $("bSavedName").hidden = true;
    if (!/^[\p{L}\p{N}]{1,64}$/u.test(id)) throw failure(undefined, 404);
    await (initial ??= startData());
    if (!cache.status.ready) throw failure(status().message, 503);
    const detail = gunDetails(cache.files, page.corrections, prefs.value, window.LANG, quests.done)(id);
    if (!detail) throw failure(t("build.notFound"), 404);
    if (builder.data?.gun.id === id && !fitsCurrentBuild(detail)) throw failure(t("web.changedParts"), 409);
    // 자료가 교체되면 이전 부품 목록으로 계산한 후보를 적용할 수 없게 한다.
    closeRecommendation();
    return {...detail, quests: quests.status, maxPlayerLevel: maxLevel(cache.files), data: status()};
  }
  switch (path) {
    case "/api/recommend":
    case "/api/recommend/range":
      return requestRecommendation(body, path.endsWith("/range"));
    case "/api/home": {
      await (initial ??= startData());
      const data = status();
      if (!cache.status.ready) {
        if ($("settings").open && settingsTab === "progress") renderProgressTab();
        throw Object.assign(new Error(data.message), {json: {data}});
      }
      const home = guns(cache.files, page.corrections, prefs.value, window.LANG, quests.done);
      return {...home, maxPlayerLevel: maxLevel(cache.files), data};
    }
    case "/api/data/refresh":
      await restored;
      await cache.refresh(true);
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
    case "/api/settings":
      if ("lang" in body) {
        await save(() => ({lang: body.lang}));
        if (query !== null) {
          const url = new URL(location.href);
          url.searchParams.delete("lang");
          history.replaceState(null, "", url);
          query = null;
        }
        applyLanguage();
        aboutInfo = await api("/api/about");
        renderSettings();
        if (prefs.problem) showSettingsError(t("web." + prefs.problem));
        await loadHome();
        if (builder.data) await builderRefresh();
        return {ok: true};
      }
      if (body.setupDone) return save(s => ({setupModes: [...s.setupModes, "pve"]}));
      return save(s => ({
        playerLevel: body.playerLevel ?? s.playerLevel, traders: {...s.traders, ...body.traders},
      }));
    case "/api/about":
      return {
        langs: ["ko", "en"].map(code => [code, t("web." + code)]), systemLang: browserLang,
        chosenLang: ["ko", "en"].includes(query) ? query : (["ko", "en"].includes(prefs.value.lang) ? prefs.value.lang : ""),
      };
    default:
      throw new Error(t("common.unknownError"));
  }
};

document.body.hidden = false;
quests.start();
