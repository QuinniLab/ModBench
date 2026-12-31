import {browserRecord} from "./cache.mjs";
import {selectedFiles} from "./quest-log.mjs";
import {MODES} from "./settings.mjs";

const READ = {mode: "read"};
const MINUTE = 60_000;

export function questSource(changed, mode = "pve") {
  const picker = typeof window.showDirectoryPicker === "function";
  let handle, worker, permission = false, selected = false, busy = false;
  let done = new Set(), rev = 0, state = "unset", folders = 0, warning = "";
  let byMode = {};
  let generation = 0, nextCheck = 0, timer, saving = Promise.resolve();

  // 첫 선택 시각을 기준으로 예약한다. 숨겨 둔 동안 기한이 지났으면 돌아올 때 한 번만 읽는다.
  function schedule() {
    clearTimeout(timer);
    if (!document.hidden && handle && !permission && !busy) {
      timer = setTimeout(check, Math.max(0, nextCheck - performance.now()));
    }
  }

  function update(next, ids = done, count = folders) {
    state = next;
    folders = count;
    if (ids.size !== done.size || [...ids].some(id => !done.has(id))) {
      rev++;
      done = ids;
    }
    schedule();
    changed();
  }

  // 읽기를 끝내기 전에 폴더를 잊어도 늦은 응답이나 저장이 다시 살려 내지 않게 한다.
  function remember(value) {
    const ticket = generation;
    saving = saving.then(async () => {
      try {
        await browserRecord("logs", value);
        if (ticket === generation) warning = "";
      } catch {
        if (ticket === generation) warning = value ? "logsUnsaved" : "forgetFailed";
      }
      if (ticket === generation) changed();
    });
  }

  function fail(next, ask = false) {
    busy = false;
    permission = ask && !!handle;
    update(next);
  }

  // 새 폴더 고르기에 실패해도 기억한 폴더의 [다시 허용]은 남기고, 안내가 바로 덮이지 않게 다음 확인을 미룬다.
  function rejected(next, waiting = permission) {
    busy = false;
    permission = waiting;
    nextCheck = performance.now() + MINUTE;
    update(next);
  }

  function scan(source, replace = false) {
    const waiting = permission;
    busy = true;
    nextCheck = performance.now() + MINUTE;
    permission = false;
    update("reading");
    if (replace) {
      worker?.terminate();
      worker = null;
    }
    try {
      worker ??= new Worker(new URL("./quest-worker.mjs", import.meta.url), {type: "module"});
      const active = worker;
      const finish = result => {
        if (active !== worker) return;
        busy = false;
        if (Array.isArray(source) || (replace && result.state !== "ok")) {
          active.terminate();
          worker = null;
        }
        if (result.state !== "ok") {
          return replace ? rejected(result.state, waiting) : fail(result.state, result.permission);
        }
        if (replace) {
          selected = true;
          if (picker) {
            handle = source;
            remember(handle);
          }
        }
        byMode = result.done;
        update("ok", byMode[mode], result.folders);
      };
      worker.onmessage = event => finish(event.data);
      worker.onerror = worker.onmessageerror = () => {
        if (active !== worker) return;
        active.terminate();
        worker = null;
        fail("error");
      };
      worker.postMessage({source, mode: MODES});
    } catch {
      worker?.terminate();
      worker = null;
      fail("error");
    }
  }

  async function check(allow = false) {
    if (busy || !handle || (!allow && document.hidden)) return;
    busy = true;
    const ticket = generation;
    try {
      // requestPermission은 [다시 허용]을 직접 눌렀을 때만 호출한다.
      const access = await (allow ? handle.requestPermission(READ) : handle.queryPermission(READ));
      if (ticket !== generation) return;
      if (access !== "granted") return fail("error", true);
      scan(handle);
    } catch {
      if (ticket === generation) fail("error", true);
    }
  }

  async function restore() {
    if (!picker) return;
    const ticket = generation;
    try {
      const saved = await browserRecord("logs");
      if (ticket !== generation || !saved) return;
      selected = true;
      if (saved.kind !== "directory" || saved.name?.toLowerCase() !== "logs") return fail("noFolder");
      handle = saved;
      check();
    } catch {
      if (ticket === generation) {
        warning = "logsUnsaved";
        changed();
      }
    }
  }

  async function choose() {
    if (busy) return;
    if (!picker) {
      const input = document.createElement("input");
      input.type = "file";
      input.setAttribute("webkitdirectory", "");
      input.onchange = () => {
        if (input.files.length) {
          generation++;
          scan(selectedFiles(input.files), true);
        }
      };
      input.click();
      return;
    }
    busy = true;
    const ticket = ++generation;
    try {
      const dir = await window.showDirectoryPicker(READ);
      // 게임 폴더를 열거하거나 기억하지 않는다. 바로 아래 Logs만 찾는다.
      const logs = dir.name.toLowerCase() === "logs" ? dir : await dir.getDirectoryHandle("Logs");
      if (ticket === generation) scan(logs, true);
    } catch (error) {
      if (ticket !== generation) return;
      busy = false;
      if (error.name === "AbortError") return schedule();
      rejected(["NotFoundError", "TypeMismatchError"].includes(error.name) ? "noFolder" : "error");
    }
  }

  function forget() {
    generation++;
    worker?.terminate();
    worker = handle = null;
    selected = permission = busy = false;
    warning = "";
    byMode = {};
    update("unset", new Set(), 0);
    if (picker) remember(null);
  }

  return {
    changeMode(next) {
      mode = next;
      update(state, byMode[mode] || new Set());
    },
    get done() { return done; },
    get status() { return {state, done: done.size, folders, rev, permission, warning}; },
    get canForget() { return selected || busy || warning === "forgetFailed"; },
    picker, choose, forget, allow: () => check(true),
    start() {
      if (!picker) return;
      restore();
      document.addEventListener("visibilitychange", schedule);
    },
  };
}
