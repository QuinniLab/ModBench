// 윈도 앱과 같은 순서로 모드와 초기화를 판정한다. 원문 대신 요청 시각과 퀘스트 사건만 기억한다.
const REPEATABLE = new Set([
  "616041eb031af660100c9967", "61604635c725987e815b1a46",
  "616051e63f96cc089c1cf37f", "616052ea3054fc0e2c24ce6e",
]);
const RESET = new Map([
  ["/client/game/profile/create", "create"], ["/client/tutor-game/profile", "tutorial"],
  ["/client/prestige/obtain", "prestige"],
]);
const HEADER = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?:\.(\d+))?/;
const REQUEST = /https:\/\/(gw-pv[ep][^/.:]*)\.escapefromtarkov\.com(?::\d+)?(\/client\/[^\s|?]*)/;
const SECOND = 1_000_000;

// 로그 줄은 PC 시계 그대로 비교한다. 시간대 변환 없이 달력 숫자를 마이크로초로 바꾼다.
function lineTime(match) {
  if (!match || match[1].startsWith("0000")) return null;
  const iso = match[1].replace(" ", "T");
  const ms = Date.parse(iso + "Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== iso) return null;
  return ms * 1000 + Number((match[2] || "").slice(0, 6).padEnd(6, "0"));
}

// 알림의 dt만 유닉스 시각이다. 윈도 앱의 datetime.fromtimestamp와 같이 로컬 시각으로 맞춘다.
function localTime(dt) {
  const seconds = Math.floor(dt);
  const fraction = (dt - seconds) * SECOND;
  const micros = fraction % 1 === 0.5 ? Math.round(fraction / 2) * 2 : Math.round(fraction);
  const offset = new Date(seconds * 1000 + Math.floor(micros / 1000)).getTimezoneOffset();
  return (seconds - offset * 60) * SECOND + micros;
}

function backendLine(line, result) {
  if (!line.includes("Request HTTPS")) return;
  const when = lineTime(HEADER.exec(line));
  if (when === null) return;
  // 윈도 앱이 따로 판별하는 예전 PvE 주소도 포함한다.
  if (/Request HTTPS.*https:\/\/gw-pve[^/]*\/client\/prestige\/obtain/.test(line)) result.legacy.push(when);
  const request = REQUEST.exec(line);
  if (!request || request[2].replace(/[/.]+$/, "") === "/client/game/mode") return;
  const host = request[1];
  const mode = host.startsWith("gw-pve") ? "pve" : host.startsWith("gw-pvp-season") ? "season" : "pvp";
  const kind = RESET.get(request[2].replace(/[/.,]+$/, ""));
  result.requests.push({when, mode, prefix: line.slice(0, 23), kind});
}

function notification(text, header) {
  let note;
  try {
    // 파이썬은 12.0 같은 실수형 알림 종류를 받지 않는다.
    note = JSON.parse(text, (key, value, context) =>
      key === "type" && /[.eE]/.test(context?.source ?? "") ? null : value);
  } catch { return; } // 깨졌거나 게임이 쓰는 중인 블록만 건너뛴다.
  const message = note?.message;
  if (![10, 11, 12].includes(message?.type)) return;
  const {dt, templateId, _id, type} = message;
  if (typeof dt !== "number" || !(dt >= 0 && dt < 32503680000) || typeof templateId !== "string" ||
      (_id != null && typeof _id !== "string") || (note.dialogId != null && typeof note.dialogId !== "string")) return;
  const parts = templateId.split(" ");
  if (parts.length !== 2 || !["description", "successMessageText", "failMessageText"].includes(parts[1]) ||
      REPEATABLE.has(parts[0])) return;
  const time = localTime(dt);
  return {id: _id ?? null, quest: parts[0], type, time, when: header ?? time};
}

function parseFile(name, text) {
  const result = {requests: [], legacy: [], events: []};
  if (/backend_/i.test(name)) {
    // 끝에 줄바꿈이 없는 요청은 다음 읽기까지 보류한다.
    for (const [line] of text.slice(0, text.lastIndexOf("\n") + 1).matchAll(/[^\r\n]+/g)) {
      backendLine(line, result);
    }
  }
  if (/push-notifications/i.test(name)) {
    let block, header;
    function finish() {
      if (!block) return;
      const event = notification(block.join("\n"), header);
      if (event) result.events.push(event);
      block = null;
    }
    for (const line of text.split(/\r\n?|\n/)) {
      const match = HEADER.exec(line);
      if (match) finish();
      if (block) block.push(line);
      else if (line.includes("Got notification | ChatMessageReceived")) {
        header = lineTime(match);
        block = [];
      }
    }
    finish(); // 마지막 알림은 줄바꿈이 없어도 JSON이 완성됐으면 사용한다.
  }
  return result;
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
// 언어별 정렬이나 숫자 정렬을 하지 않는다. 윈도 NTFS의 대소문자 무시 이름 순서다.
const byName = (a, b) => compare(a.name.toUpperCase(), b.name.toUpperCase()) || compare(a.name, b.name);

function modeAt(requests, when) {
  let lo = 0, hi = requests.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (requests[mid].when <= when) lo = mid + 1;
    else hi = mid;
  }
  return requests[lo - 1]?.mode ?? "pve";
}

export function doneQuestIds(folders, mode) {
  if (!["pve", "pvp", "season"].includes(mode)) throw new RangeError();
  let prestige = -Infinity, created = -Infinity;
  const creates = [], tutorials = [], events = [];
  for (const files of folders) {
    const requests = files.flatMap(f => f.requests);
    requests.sort((a, b) => a.when - b.when || compare(a.prefix, b.prefix));
    for (const r of requests) {
      if (r.mode !== mode) continue;
      if (r.kind === "prestige") prestige = Math.max(prestige, r.when);
      if (r.kind === "create") creates.push(r.when);
      if (r.kind === "tutorial") tutorials.push(r.when);
    }
    for (const file of files) {
      if (mode === "pve") {
        for (const t of file.legacy) if (modeAt(requests, t) === mode) prestige = Math.max(prestige, t);
      }
      for (const event of file.events) if (modeAt(requests, event.when) === mode) events.push(event);
    }
  }
  // 게임을 껐다 켠 경우도 있어 폴더를 모두 읽은 다음에 초기화를 확정한다.
  for (const time of creates) {
    if (tutorials.some(t => t >= time && t - time <= 120 * SECOND)) created = Math.max(created, time);
  }
  const since = created - prestige > 1800 * SECOND ? created : prestige;
  // 모드·초기화 필터 뒤에 중복을 덮는다. 같은 서버 시각이면 처음 등장한 메시지 순서를 지킨다.
  const messages = new Map(), done = new Set();
  for (const event of events) if (event.when >= since) messages.set(event.id, event);
  for (const event of [...messages.values()].sort((a, b) => a.time - b.time)) {
    if (event.type === 12) done.add(event.quest);
    else done.delete(event.quest);
  }
  return done;
}

const logFolder = name => /^log_/i.test(name);
const logFile = name => /\.log$/i.test(name) && /backend_|push-notifications/i.test(name);

// 폴더 입력의 상대 경로는 워커로 복제할 때 사라질 수 있다. 필요한 두 단계 이름만 먼저 검사한다.
export function selectedFiles(files) {
  const folders = new Map();
  for (const file of files) {
    const path = file.webkitRelativePath.split("/");
    if (path.length < 3 || path[0].toLowerCase() !== "logs" || !logFolder(path[1])) continue;
    if (!folders.has(path[1])) folders.set(path[1], []);
    if (path.length === 3 && path[2] === file.name && logFile(file.name)) folders.get(path[1]).push(file);
  }
  return Array.from(folders, ([name, files]) => ({name, files}));
}

async function children(dir, kind, accept) {
  const entries = [];
  for await (const entry of dir.values()) {
    if (entry.kind === kind && accept(entry.name)) entries.push(entry);
  }
  return entries;
}

// 한 워커는 한 폴더만 맡는다. 읽기 실패 시 부분 결과를 반환하지 않는다.
export async function scanLogs(source, cache, mode) {
  const picked = Array.isArray(source);
  if (!picked && source.name.toLowerCase() !== "logs") return null;
  const folders = picked ? source : await children(source, "directory", logFolder);
  if (!folders.length) return null;
  const next = new Map(), parsed = [];
  for (const folder of folders.sort(byName)) {
    const entries = picked ? folder.files : await children(folder, "file", logFile);
    const files = [];
    for (const entry of entries.sort(byName)) {
      const key = folder.name + "/" + entry.name;
      const file = picked ? entry : await entry.getFile();
      const {size, lastModified} = file;
      let row = cache.get(key);
      if (!row || row.size !== size || row.lastModified !== lastModified) {
        row = {size, lastModified, data: parseFile(entry.name, await file.text())};
      }
      files.push(row.data);
      next.set(key, row);
    }
    parsed.push(files);
  }
  // 폴더 입력도 다시 고를 필요 없이 모드를 바꿀 수 있게 같은 해석 결과에서 각각 센다.
  const done = Array.isArray(mode)
    ? Object.fromEntries(mode.map(m => [m, doneQuestIds(parsed, m)]))
    : doneQuestIds(parsed, mode);
  return {cache: next, done, folders: folders.length};
}
