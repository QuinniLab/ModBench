// web_quests.py가 만든 시험 폴더에 브라우저의 읽기 전용 폴더·파일 모양을 씌운다.
import assert from "node:assert/strict";
import {readFileSync, readdirSync, statSync} from "node:fs";
import {join} from "node:path";
import {scanLogs, selectedFiles} from "../web/quest-log.mjs";

function directory(path, name, reads) {
  return {
    name, kind: "directory",
    async *values() {
      assert.ok(name === "Logs" || /^log_/i.test(name));
      for (const entry of readdirSync(path, {withFileTypes: true}).reverse()) {
        const file = join(path, entry.name);
        if (entry.isDirectory()) yield directory(file, entry.name, reads);
        else yield {
          kind: "file", name: entry.name,
          async getFile() {
            assert.match(entry.name, /(?:backend_|push-notifications).*\.log$/i);
            const {size, mtimeMs} = statSync(file);
            return {name: entry.name, size, lastModified: mtimeMs, text() {
              reads.count++;
              return readFileSync(file, "utf8");
            }};
          },
        };
      }
    },
  };
}

const cases = JSON.parse(readFileSync(0, "utf8"));
for (const [index, [path, expected]] of cases.entries()) {
  const reads = {count: 0};
  const logs = directory(path, "Logs", reads);
  const all = await scanLogs(logs, new Map(), Object.keys(expected));
  let cache = all.cache;
  for (const [mode, ids] of Object.entries(expected)) {
    assert.deepEqual([...all.done[mode]].sort(), ids);
    const result = await scanLogs(logs, cache, mode);
    assert.deepEqual([...result.done].sort(), ids, "case " + index + " / " + mode);
    cache = result.cache;
    assert.equal(reads.count, cache.size);
  }
}

// 같은 크기 덮어쓰기, 추가, 쓰다 만 알림, 읽기 실패, 폴더 입력의 범위
let count = 0, blocked = false;
const body = id => "Got notification | ChatMessageReceived\n" +
  JSON.stringify({message: {_id: id, dt: 1, type: 12, templateId: id + " successMessageText"}});
const mock = (path, value) => ({
  name: path.split("/").at(-1), webkitRelativePath: path, size: value.length, lastModified: 1,
  async text() {
    if (blocked) throw new Error();
    count++;
    return value;
  },
});
const changing = mock("Logs/log_1/push-notifications.log", body("a"));
const files = selectedFiles([
  changing, mock("Logs/log_2/push-notifications.log", body("b")),
  mock("Logs/log_1/other.log", body("c")), mock("Logs/log_1/sub/push-notifications.log", body("d")),
  mock("Logs/other/push-notifications.log", body("e")), mock("Game/Logs/log_1/push-notifications.log", body("f")),
]);
let result = await scanLogs(files, new Map(), "pve");
assert.deepEqual([...result.done], ["a", "b"]);
const update = async (value, lastModified) => {
  Object.assign(changing, mock(changing.webkitRelativePath, value), {lastModified});
  result = await scanLogs(files, result.cache, "pve");
};
await update(body("z"), 2);
assert.deepEqual([...result.done], ["z", "b"]);
const cut = body("new").slice(0, -1);
await update(cut, 2);
assert.deepEqual([...result.done], ["b"]);
blocked = true;
await assert.rejects(update(body("new"), 2));
assert.deepEqual([...result.done], ["b"]);
blocked = false;
await update(body("new"), 2);
assert.deepEqual([...result.done], ["new", "b"]);
assert.equal(count, 5);
assert.equal(await scanLogs([], new Map(), "pve"), null);
console.log("OK:", cases.length, "folders x 3 modes, cache and selection");
