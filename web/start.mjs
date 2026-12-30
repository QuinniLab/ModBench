// 윈도 화면 스크립트가 등록한 시작 처리보다 먼저 서버 호출과 웹에서 빠지는 기능을 연결한다.
import {dataCache} from "./cache.mjs";
import {guns, maxLevel, userLevels} from "./catalog.mjs";
import {preferences, language} from "./settings.mjs";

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
  $("miniBody").replaceChildren(el("p", "", t("web.soon")), link("web.download", page.download, "btn primary"));
}
applyLanguage();
$("miniClose").onclick = () => $("miniDialog").close();

// 조립 주소로 들어와도 홈을 유지한다. 아직 쓰지 않는 화면의 호출만 비운다.
window.removeEventListener("hashchange", window.route);
window.route = hideRoutePop;
window.addEventListener("hashchange", hideRoutePop);
window.renderModeSwitch = window.renderBuilds = window.toggleAlerts = window.pollAlerts = () => {};

const cache = dataCache();
const restored = cache.restore();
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
    updating, revision, quests: {rev: 0},
  };
}

// 타이머와 수동 새로고침이 겹쳐도 한 번만 받는다. 저장본이 있으면 기다리지 않는다.
async function startData() {
  await restored;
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

function save(change) {
  const user = prefs.update(change);
  showData(status());
  if (prefs.problem) showSettingsError(t("web." + prefs.problem));
  return state.data ? userLevels(user, state.data.traders, state.data.maxPlayerLevel) : user;
}

window.openGun = id => {
  hideRoutePop();
  const gun = state.data?.guns.find(g => g.id === id);
  if (!gun) return;
  state.data.settings = save(s => ({recent: [id, ...s.recent]}));
  renderRecent();
  $("miniTitle").textContent = gun.name;
  $("miniDialog").showModal();
};

window.renderProgressTab = () => {
  const target = $("setProgress");
  if (!state.data) {
    target.replaceChildren(el("p", "note", cache.status.problem ? status().message : t("common.loading")));
    return;
  }
  const levels = setSection(t("levels.title"), t("levels.note"));
  levels.append(levelGrid());
  target.replaceChildren(levels, el("p", "set-item set-help", t("web.quests")));
  if (prefs.problem) target.prepend(el("p", "set-result bad set-error", t("web." + prefs.problem)));
};

window.api = async (path, body) => {
  switch (path) {
    case "/api/home": {
      await (initial ??= startData());
      const data = status();
      if (!cache.status.ready) {
        if ($("settings").open && settingsTab === "progress") renderProgressTab();
        throw Object.assign(new Error(data.message), {json: {data}});
      }
      const home = guns(cache.files, page.corrections, prefs.value, window.LANG);
      return {...home, maxPlayerLevel: maxLevel(cache.files), data};
    }
    case "/api/data/refresh":
      await restored;
      await cache.refresh(true);
      return status();
    case "/api/favorite":
      return save(s => {
        const favorites = s.favorites.filter(id => id !== body.id);
        if (body.on) favorites.push(body.id);
        return {favorites};
      });
    case "/api/settings":
      if ("lang" in body) {
        save(() => ({lang: body.lang}));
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
