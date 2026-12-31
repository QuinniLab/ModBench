import {record} from "./data.mjs";
import {validId} from "./settings.mjs";

// 서버와 같이 글자 수는 유니코드 문자 기준으로 센다. 빈 자리 고정은 null이다.
function validSlots(value, nullable) {
  if (!record(value) || Object.keys(value).length > 300) return false;
  return Object.entries(value).every(([path, id]) => [...path].length <= 2000 &&
    ((nullable && id === null) || (typeof id === "string" && [...id].length <= 64)));
}

function number(value, low, high) {
  return value == null || (Number.isFinite(value) && value >= low && value <= high);
}

export function validate(body, range, lookup, failure) {
  if (!record(body) || !validId(body.gun) || (body.locks !== undefined && !validSlots(body.locks, true)) ||
      (body.onlyBuyable !== undefined && typeof body.onlyBuyable !== "boolean")) throw failure();
  const detail = lookup(body.gun);
  if (!detail) throw failure(undefined, 404);
  if (body.current != null && !validSlots(body.current, false)) throw failure();
  if (!range && !(number(body.ergoMin, -1000, 1000) && number(body.recoilMax, 0, 100000) &&
      number(body.budget, 0, 1e10))) throw failure();
  return detail;
}

// 한 번에 계산 하나만 유지한다. 닫거나 새로 요청하면 이전 작업과 대기 중인 약속도 함께 끝낸다.
let cancel;
export function stopCalculation() {
  cancel?.();
}

export function calculate({gun, parts}, body, range) {
  stopCalculation();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./recommend-worker.mjs", import.meta.url), {type: "module"});
    function finish(result) {
      if (cancel !== abort) return;
      cancel = null;
      worker.terminate();
      if (result) resolve(result);
      else reject(new Error());
    }
    const abort = () => finish(null);
    cancel = abort;
    worker.onmessage = event => finish(event.data?.result);
    worker.onmessageerror = abort;
    worker.onerror = event => {
      event.preventDefault();
      abort();
    };
    try {
      worker.postMessage({detail: {gun, parts}, body, range});
    } catch {
      abort();
    }
  });
}
