// 화면 코드보다 먼저 설치한다. 오류 원문과 주소는 기록하지 않고 빌드에 포함된 파일만 구분한다.
const webReport = (() => {
  const script = document.currentScript;
  const files = new Map(script.dataset.files.split(" ").map(path =>
    [new URL(path, script.src).href, path.split("/").pop().replace(/\.[a-f0-9]{8}(?=\.m?js$)/, "").replace(/\.m?js$/, "")]));
  const sources = new Set([...files.values(), "unknown", "browser"]);
  const types = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError",
    "EvalError", "AggregateError", "SecurityError", "QuotaExceededError", "NotAllowedError", "DataCloneError"]);
  const alerts = new Set(["DATA-01", "LOG-01", "SAVE-01", "SAVE-02"]);
  const storageKey = "modbench:report";
  const recent = [], sent = new Map();
  let lastCodes = [], count = 0, sequence = 0;

  // 새로고침 뒤에도 이 탭에서만 최근 30줄을 유지한다. 저장소에서 읽을 때도 허용한 값만 다시 조립한다.
  try {
    const rows = JSON.parse(sessionStorage.getItem(storageKey));
    for (const row of Array.isArray(rows) ? rows.slice(-30) : []) {
      if (!Number.isSafeInteger(row?.at) || !Number.isFinite(new Date(row.at).getTime())) continue;
      if (alerts.has(row.code) && typeof row.on === "boolean") {
        recent.push({at: row.at, code: row.code, on: row.on});
      } else if (sources.has(row.file) && Number.isSafeInteger(row.line) && types.has(row.type)) {
        recent.push({at: row.at, file: row.file, line: row.line, type: row.type, ack: row.ack === true, n: ++sequence});
      }
    }
  } catch { /* 저장소가 막혀 있으면 메모리만 쓴다. */ }

  function store() {
    try { sessionStorage.setItem(storageKey, JSON.stringify(recent)); } catch { /* 이 화면에서는 계속 기록한다. */ }
  }

  function note(event) {
    recent.push({at: Date.now(), ...event});
    if (recent.length > 30) recent.shift();
    store();
  }

  const codeOf = row => `ERR-js-${row.file}-${row.line}`;
  function describe(row) {
    const text = row.file ? codeOf(row) + " " + row.type :
      t(row.on ? "report.alert_on" : "report.alert_off", {code: row.code});
    return new Date(row.at).toISOString() + " " + text;
  }

  function place(error, url, line) {
    if (files.has(url) && Number.isInteger(line)) return [files.get(url), line];
    if (typeof error?.stack === "string") {
      for (const row of error.stack.split("\n").slice(1)) {
        const match = /(?:@|\(|\s)(https?:\/\/[^\s()]+):([0-9]+):[0-9]+\)?$/.exec(row);
        if (match && files.has(match[1])) return [files.get(match[1]), Number(match[2])];
      }
    }
    return [error ? "unknown" : "browser", 0];
  }

  function record(error, url, line) {
    try {
      if (count >= 20 || error?.fromServer || error?.name === "AbortError") return;
      const name = error?.name;
      const type = types.has(name) ? name : "Error";
      const [file, row] = place(error, url, line);
      const key = file + ":" + row + ":" + type, now = Date.now();
      if (now - (sent.get(key) ?? -Infinity) < 60000) return;
      sent.set(key, now);
      count++;
      note({file, line: Number.isSafeInteger(row) ? row : 0, type, n: ++sequence});
    } catch { /* 오류 기록 실패로 화면을 멈추지 않는다. */ }
  }
  window.addEventListener("error", e => {
    if (e.target === window) record(e.error, e.filename, e.lineno);
  });
  window.addEventListener("unhandledrejection", e => record(e.reason));

  function browser() {
    // 브라우저 식별 문자열 전체를 복사하지 않는다. 제품명과 숫자만 허용한다.
    for (const [label, rule] of [
      ["Edge", /(?:Edg|EdgiOS|EdgA)\/([\d.]+)/], ["Opera", /OPR\/([\d.]+)/],
      ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/], ["Chrome", /(?:Chrome|CriOS)\/([\d.]+)/],
      ["Safari", /Version\/([\d.]+).*Safari/],
    ]) {
      const match = rule.exec(navigator.userAgent);
      if (match) return label + " " + match[1];
    }
    return "-";
  }

  return {
    alerts(data, logs, prefs) {
      const codes = [];
      if (data.problem) codes.push("DATA-01");
      if (logs.state === "error") codes.push("LOG-01");
      if (prefs.readFailed || prefs.problem === "recovered") codes.push("SAVE-01");
      if (data.memory || logs.warning || (prefs.problem === "unsaved" && !prefs.readFailed)) codes.push("SAVE-02");
      for (const code of alerts) {
        const on = codes.includes(code);
        if (on !== lastCodes.includes(code)) note({code, on});
      }
      lastCodes = codes;
      const errors = [];
      for (const row of recent.slice().reverse()) {
        if (!row.file || row.ack) continue;
        const code = codeOf(row);
        if (!errors.some(e => e.code === code && e.type === row.type)) {
          errors.push({code, type: row.type, n: row.n});
        }
      }
      return {codes, errors};
    },
    ack(upto) {
      for (const row of recent) if (row.n <= upto) row.ack = true;
      store();
    },
    info() { return {browser: browser(), recent: recent.map(describe).join("\n") || "-"}; },
  };
})();
