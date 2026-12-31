// 파이썬 쪽과 같은 총 자료·현재 조립·조건으로 시간과 결과를 돌려준다.
import {recommend, front_2d} from "../web/recommend.mjs";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const {details, current, tests, scale} = JSON.parse(input);

const start = performance.now();
front_2d(details.max, {current});
const middle = performance.now();
const {exact} = recommend(details.max, {current});
const speed = {range: (middle - start) / 1000, recommend: (performance.now() - middle) / 1000, exact};
const answers = {};
for (const [level, cases] of Object.entries(tests)) {
  for (const [name, options] of Object.entries(cases)) {
    const detail = details[level], body = {current, ...options};
    const front = front_2d(detail, body, scale);
    answers[level + "/" + name] = {front, ...recommend(detail, body, scale)};
  }
}
process.stdout.write(JSON.stringify({speed, answers}));
