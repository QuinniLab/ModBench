import {scanLogs} from "./quest-log.mjs";

let cache = new Map();
let zone;

self.onmessage = async ({data: {source, mode}}) => {
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone !== local) {
      cache.clear();
      zone = local;
    }
    const result = await scanLogs(source, cache, mode);
    if (!result) return self.postMessage({state: "noFolder"});
    cache = result.cache;
    self.postMessage({state: "ok", done: result.done, folders: result.folders});
  } catch (error) {
    // 예외 메시지에 들어갈 수 있는 경로나 파일 이름은 밖으로 보내지 않는다.
    self.postMessage({state: "error", permission: error.name === "NotAllowedError"});
  }
};
