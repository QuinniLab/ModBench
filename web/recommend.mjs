// 윈도 앱의 자리 나무 탐색과 같은 순서로 계산한다. 화면과 분리해 비교 시험에서도 쓴다.
import {rounded} from "./catalog.mjs";

const U = 20, UNKNOWN_PRICE = 10 ** 9, QUICK_SCAN = 3000;
const GOALS = ["cheap", "recoil", "ergo"];
const TIME_LIMIT = 6, RANGE_LIMIT = 5, CLOSEST_LIMIT = 3;
const TIMEOUT = Symbol();
const now = () => performance.now() / 1000;
const units = value => rounded((value || 0) * U, 0);
const buyable = p => p.buy === "trader" || p.buy === "flea" || p.buy === "barter";
const empty = {e: 0, r: 0, cost: 0, mask: 0n, choice: null};

function add(index, key, value) {
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(value);
}

// 자리 자체를 막는 관계도 그 자리에 들어갈 수 있는 모든 부품과 연결한다.
function conflictPartners({gun, parts}) {
  const categories = new Map(), slots = new Map(), partners = new Map();
  for (const [id, p] of Object.entries(parts)) {
    for (const cat of p.categories) add(categories, cat, id);
  }
  for (const item of [gun, ...Object.values(parts)]) {
    for (const s of item.slots) {
      for (const id of s.allowed) if (Object.hasOwn(parts, id)) add(slots, s.id, id);
    }
  }
  for (const [id, p] of Object.entries(parts)) {
    const link = other => {
      if (id === other) return;
      add(partners, id, other);
      add(partners, other, id);
    };
    for (const x of p.conflicts.items) if (Object.hasOwn(parts, x)) link(x);
    for (const cat of p.conflicts.categories) categories.get(cat)?.forEach(link);
    for (const slot of p.conflicts.slots) slots.get(slot)?.forEach(link);
  }
  return partners;
}

// 나누는 순서도 답에 영향을 준다. 실제로 차지한 자리 순서대로 첫 충돌을 찾는다.
function firstClash({parts}, build) {
  const entries = Object.entries(build);
  for (let i = 0; i < entries.length; i++) {
    const [pa, ia] = entries[i], a = parts[ia], ca = a.conflicts;
    for (let j = i + 1; j < entries.length; j++) {
      const [pb, ib] = entries[j], b = parts[ib], cb = b.conflicts;
      if (ca.items.includes(ib) || cb.items.includes(ia) ||
          ca.categories.some(c => b.categories.includes(c)) || cb.categories.some(c => a.categories.includes(c)) ||
          ca.slots.includes(pb.slice(pb.lastIndexOf("/") + 1)) ||
          cb.slots.includes(pa.slice(pa.lastIndexOf("/") + 1))) return [ia, ib];
    }
  }
  return null;
}

// 에르고 내림차순으로 훑으며 반동별 최소 가격을 계단으로 유지한다.
// 완전히 같은 점은 먼저 온 쪽이 남는다. 다른 묶음과 비교할 때는 부분집합이 먼저다.
function staircase(points, mine) {
  points.sort((a, b) => b.e - a.e || a.r - b.r || a.cost - b.cost ||
    (mine == null ? 0 : (a.mask === mine) - (b.mask === mine)));
  const steps = [], kept = [];
  for (const p of points) {
    let lo = 0, hi = steps.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (steps[mid].r <= p.r) lo = mid + 1;
      else hi = mid;
    }
    if (lo && steps[lo - 1].cost <= p.cost) continue;
    if (mine == null || p.mask === mine) kept.push(p);
    let end = lo;
    while (end < steps.length && steps[end].cost >= p.cost) end++;
    steps.splice(lo, end - lo, p);
  }
  return kept;
}

function prune(points) {
  if (points.length < 2) return points;
  const groups = new Map();
  for (const p of points) {
    if (!groups.has(p.mask)) groups.set(p.mask, []);
    groups.get(p.mask).push(p);
  }
  if (groups.size === 1) return staircase(points);
  for (const [mask, group] of groups) groups.set(mask, staircase(group));
  const out = [];
  for (const [mask, group] of groups) {
    const subs = [];
    for (const [m, others] of groups) {
      if (m !== mask && (m & mask) === m) for (const p of others) subs.push(p);
    }
    for (const p of subs.length ? staircase(subs.concat(group), mask) : group) out.push(p);
  }
  return out;
}

function accumulate(total, counts) {
  for (const [id, n] of counts) total.set(id, (total.get(id) || 0) + n);
}

class Solver {
  constructor(context, forbid, usePrice, deadline) {
    Object.assign(this, context, {forbid, usePrice, deadline});
    this.best = new Map();
    this.inside = new Map();
    this.classes = new Map();
    this.bits = new Map();
    this.strip = new Map();
    this.blocked = new Map();
    const {slots, id} = this.gun;
    this.total = this.countPaths(slots, id);
    this.findLocal(slots, id, new Map());
    for (const [key, mates] of this.classes) {
      let mask = 0n;
      for (const id of mates) mask |= this.bits.get(id) || 0n;
      this.blocked.set(key, mask);
    }
  }

  checkTime() {
    if (now() > this.deadline) throw TIMEOUT;
  }

  options(slot, path) {
    if (this.locks.has(path)) {
      const id = this.locks.get(path);
      if ((id === null && !slot.required) || (slot.allowed.includes(id) && Object.hasOwn(this.parts, id))) return [id];
    }
    const out = slot.required ? [] : [null];
    for (const id of slot.allowed) {
      if (!Object.hasOwn(this.parts, id) || this.forbid.has(id)) continue;
      if (!this.onlyBuyable || buyable(this.parts[id])) out.push(id);
    }
    return out;
  }

  slotBest(slot, path) {
    if (this.best.has(path)) return this.best.get(path);
    let e = -Infinity, r = Infinity;
    for (const id of this.options(slot, path)) {
      const part = id === null ? null : this.parts[id];
      let se = units(part?.ergo), sr = units(part?.recoil);
      for (const child of part?.slots || []) {
        const best = this.slotBest(child, path + "/" + child.id);
        se += best.e;
        sr += best.r;
      }
      e = Math.max(e, se);
      r = Math.min(r, sr);
    }
    const result = e === -Infinity ? {e: -1e9, r: 1e9} : {e, r};
    this.best.set(path, result);
    return result;
  }

  countPaths(slots, path) {
    const total = new Map();
    for (const s of slots) accumulate(total, this.slotInside(s, path + "/" + s.id));
    return total;
  }

  slotInside(slot, path) {
    if (!this.inside.has(path)) {
      this.checkTime();
      const count = new Map();
      for (const id of this.options(slot, path)) {
        if (id === null) continue;
        count.set(id, (count.get(id) || 0) + 1);
        accumulate(count, this.countPaths(this.parts[id].slots, path));
      }
      this.inside.set(path, count);
    }
    return this.inside.get(path);
  }

  // 서로 다른 두 자리에서만 만나는 충돌은 아래부터 처리한다.
  // 정리할 경로와 상대 집합이 같으면 같은 비트. BigInt라 묶음 수에 제한이 없다.
  findLocal(slots, path, seen) {
    this.checkTime();
    if (!slots.length) return;
    const paths = slots.map(s => path + "/" + s.id);
    for (const [i, slot] of slots.entries()) {
      const sp = paths[i];
      for (const id of this.options(slot, sp)) {
        if (id === null || seen.get(sp)?.has(id)) continue;
        add(seen, sp, id);
        this.findLocal(this.parts[id].slots, sp, seen);
      }
    }
    const inside = slots.map((s, i) => this.slotInside(s, paths[i]));
    const counts = new Map(), where = new Map();
    for (const row of inside) accumulate(counts, row);
    for (const [id, n] of counts) {
      if (!this.partners.has(id) || this.total.get(id) !== n) continue;
      const i = inside.findIndex(row => row.has(id));
      if (!inside.some((row, j) => j !== i && row.has(id))) where.set(id, i);
    }
    for (const [id, i] of where) {
      if (this.bits.has(id)) continue;
      const mates = [...this.partners.get(id)].filter(x => where.has(x) && where.get(x) !== i);
      if (!mates.length) continue;
      const key = JSON.stringify([path, mates.sort()]);
      if (!this.classIds.has(key)) {
        const bit = 1n << BigInt(this.classes.size);
        this.classIds.set(key, bit);
        this.classes.set(bit, mates);
        this.strip.set(path, (this.strip.get(path) || 0n) | bit);
      }
      this.bits.set(id, this.classIds.get(key));
    }
  }

  classIds = new Map();

  join(a, b) {
    if (!a || !b) return a | b;
    if (!this.blocked.has(a)) {
      let mask = 0n;
      for (let rest = a; rest; rest &= rest - 1n) mask |= this.blocked.get(rest & -rest);
      this.blocked.set(a, mask);
    }
    return this.blocked.get(a) & b ? null : a | b;
  }

  itemFront(slots, path, need, allow) {
    if (!slots.length) return [empty];
    const paths = slots.map(s => path + "/" + s.id);
    const bests = slots.map((s, i) => this.slotBest(s, paths[i]));
    let afterE = 0, afterR = 0;
    for (const b of bests) { afterE += b.e; afterR += b.r; }
    let front = [empty];
    for (const [i, slot] of slots.entries()) {
      afterE -= bests[i].e;
      afterR -= bests[i].r;
      let maxE = -Infinity, minR = Infinity;
      for (const p of front) { maxE = Math.max(maxE, p.e); minR = Math.min(minR, p.r); }
      const sf = this.slotFront(slot, paths[i], need - maxE - afterE, allow - minR - afterR);
      const out = [];
      for (const x of front) {
        for (const y of sf) {
          const e = x.e + y.e, r = x.r + y.r;
          if (e + afterE < need || r + afterR > allow) continue;
          const mask = this.join(x.mask, y.mask);
          if (mask !== null) out.push({e, r, cost: x.cost + y.cost, mask, choice: [x.choice, y.choice]});
        }
      }
      front = prune(out);
      if (!front.length) return [];
    }
    const strip = this.strip.get(path);
    if (strip && front.some(p => p.mask & strip)) {
      front = prune(front.map(p => ({...p, mask: p.mask & ~strip})));
    }
    return front;
  }

  slotFront(slot, path, need, allow) {
    this.checkTime();
    const points = [];
    for (const id of this.options(slot, path)) {
      if (id === null) {
        if (need <= 0 && allow >= 0) points.push(empty);
        continue;
      }
      const part = this.parts[id], e = units(part.ergo), r = units(part.recoil);
      const cost = this.usePrice ? part.price?.price ?? UNKNOWN_PRICE : 0;
      const own = this.bits.get(id) || 0n;
      for (const s of this.itemFront(part.slots, path, need - e, allow - r)) {
        if (e + s.e < need || r + s.r > allow) continue;
        const mask = this.join(own, s.mask);
        if (mask !== null) points.push({e: e + s.e, r: r + s.r, cost: cost + s.cost, mask, choice: [path, id, s.choice]});
      }
    }
    return prune(points);
  }
}

function flatten(choice) {
  const build = {}, stack = [choice];
  while (stack.length) {
    const c = stack.pop();
    if (!c) continue;
    if (c.length === 3) {
      build[c[0]] = c[1];
      stack.push(c[2]);
    } else stack.push(...c);
  }
  return build;
}

// 고정한 자리의 위쪽 부품과 현재 탄창도 그대로 둔다.
function context({gun, parts}, {locks = {}, current, onlyBuyable = true}) {
  const fixed = new Map(Object.entries(locks));
  if (current) {
    for (const path of Object.keys(locks)) {
      const ids = path.split("/");
      for (let n = 2; n < ids.length; n++) {
        const parent = ids.slice(0, n).join("/");
        if (!fixed.has(parent) && Object.hasOwn(current, parent)) fixed.set(parent, current[parent]);
      }
    }
  }
  for (const slot of gun.slots) {
    const allowed = slot.allowed.filter(id => Object.hasOwn(parts, id));
    if (!allowed.length || allowed.some(id => parts[id].capacity == null)) continue;
    const path = gun.id + "/" + slot.id;
    if (fixed.has(path)) continue;
    if (current?.[path]) fixed.set(path, current[path]);
    else if (!slot.required) fixed.set(path, null);
  }
  return {gun, parts, locks: fixed, onlyBuyable, partners: conflictPartners({gun, parts})};
}

function treeOK({gun, parts, locks}, build) {
  const seen = new Set();
  function walk(slots, path) {
    for (const slot of slots) {
      const sp = path + "/" + slot.id, id = build[sp], lock = locks.get(sp);
      if (lock === null && !slot.required && id != null) return false;
      if (lock != null && lock !== "-" && id !== lock) return false;
      if (id == null) {
        if (slot.required) return false;
        continue;
      }
      if (!slot.allowed.includes(id) || !Object.hasOwn(parts, id)) return false;
      seen.add(sp);
      if (!walk(parts[id].slots, sp)) return false;
    }
    return true;
  }
  if (!walk(gun.slots, gun.id) || seen.size !== Object.keys(build).length) return false;
  for (const [path, id] of locks) if (id !== null && !seen.has(path)) return false;
  return true;
}

function stats(gun, p) {
  const factor = 1 + p.r / U / 100;
  return {
    ergo: rounded((gun.ergo || 0) + p.e / U),
    recoilV: Math.floor((gun.recoilV || 0) * factor + 0.5),
    recoilH: Math.floor((gun.recoilH || 0) * factor + 0.5),
  };
}

function candidate({gun, parts}, goal, {p, build}) {
  let price = gun.price?.price ?? 0, unknownPrices = gun.price == null ? 1 : 0;
  for (const id of Object.values(build)) {
    if (parts[id].price) price += parts[id].price.price;
    else unknownPrices++;
  }
  return {goal, build, ...stats(gun, p), price, unknownPrices};
}

function currentPoint(ctx, current) {
  if (!current) return null;
  const {parts, locks, onlyBuyable} = ctx;
  let e = 0, r = 0, cost = 0;
  for (const [path, id] of Object.entries(current)) {
    if (!Object.hasOwn(parts, id)) return null;
    const part = parts[id];
    if (onlyBuyable && !buyable(part) && locks.get(path) !== id) return null;
    e += units(part.ergo);
    r += units(part.recoil);
    cost += part.price?.price ?? UNKNOWN_PRICE;
  }
  return {p: {e, r, cost}, build: {...current}};
}

// 같은 제외 집합은 목표가 달라도 다시 쓰되, 목표별 정렬은 항상 원래 순서에서 시작한다.
function fronts(ctx, need = -Infinity, allow = Infinity, ok = null) {
  const cache = new Map();
  return (forbid, deadline) => {
    const key = JSON.stringify([...forbid].sort());
    if (!cache.has(key)) {
      const solver = new Solver(ctx, forbid, true, deadline);
      const points = solver.itemFront(ctx.gun.slots, ctx.gun.id, need, allow);
      cache.set(key, ok ? points.filter(ok) : points);
    }
    return cache.get(key);
  };
}

const compareGoal = {
  cheap: (a, b) => a.cost - b.cost || a.r - b.r || b.e - a.e,
  recoil: (a, b) => a.r - b.r || a.cost - b.cost || b.e - a.e,
  ergo: (a, b) => b.e - a.e || a.cost - b.cost || a.r - b.r,
};

function search(ctx, frontFor, compare, start, deadline) {
  let best = start;
  const locked = new Set(ctx.locks.values());
  try {
    const root = new Set();
    const sorted = frontFor(root, deadline).slice().sort(compare);
    for (const p of sorted.slice(0, QUICK_SCAN)) {
      if (best && compare(p, best.p) >= 0) break;
      const build = flatten(p.choice);
      if (treeOK(ctx, build) && !firstClash(ctx, build)) {
        best = {p, build};
        break;
      }
    }
    const queue = [root];
    while (queue.length) {
      if (now() > deadline) return {best, exact: false};
      const forbid = queue.pop();
      const points = forbid === root ? sorted : frontFor(forbid, deadline).slice().sort(compare);
      for (const p of points) {
        if (best && compare(p, best.p) >= 0) break;
        const build = flatten(p.choice);
        if (!treeOK(ctx, build)) continue;
        const clash = firstClash(ctx, build);
        if (!clash) best = {p, build};
        else for (const id of clash) {
          if (!locked.has(id) && !forbid.has(id)) queue.push(new Set(forbid).add(id));
        }
        break;
      }
    }
    return {best, exact: true};
  } catch (error) {
    if (error !== TIMEOUT) throw error;
    return {best, exact: false};
  }
}

function closest(ctx, {ergoMin, recoilMax}, limit) {
  const deadline = now() + limit, frontFor = fronts(ctx);
  let base;
  try {
    base = frontFor(new Set(), deadline);
  } catch (error) {
    if (error !== TIMEOUT) throw error;
    return {candidates: [], exact: false};
  }
  if (!base.length) return {candidates: [], exact: true};
  let e0 = Infinity, e1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  for (const p of base) {
    const {ergo, recoilV} = stats(ctx.gun, p);
    e0 = Math.min(e0, ergo);
    e1 = Math.max(e1, ergo);
    r0 = Math.min(r0, recoilV);
    r1 = Math.max(r1, recoilV);
  }
  // 가까운 조합은 예산을 빼고 각 막대 폭에 견줘 모자란 정도로 정렬한다.
  const gaps = new Map();
  function gap(p) {
    if (!gaps.has(p)) {
      const {ergo, recoilV} = stats(ctx.gun, p);
      const e = Math.max(0, (ergoMin ?? ergo) - ergo) / (e1 - e0 || 1);
      const r = Math.max(0, recoilV - (recoilMax ?? recoilV)) / (r1 - r0 || 1);
      gaps.set(p, [Math.max(e, r), e + r]);
    }
    return gaps.get(p);
  }
  const compare = (a, b) => gap(a)[0] - gap(b)[0] || gap(a)[1] - gap(b)[1] || a.cost - b.cost;
  const {best, exact} = search(ctx, frontFor, compare, null, deadline);
  return {candidates: best ? [candidate(ctx, "closest", best)] : [], exact};
}

// 세 번째 인자는 비교 시험에서만 쓴다. 화면 요청의 값으로 시간 제한을 바꾸지 않는다.
export function recommend(detail, options = {}, scale = 1) {
  const ctx = context(detail, options), {gun} = ctx;
  const {ergoMin, recoilMax, budget, current} = options;
  const need = ergoMin == null ? -Infinity : Math.ceil(rounded((ergoMin - (gun.ergo || 0)) * U * 1000, 0) / 1000);
  const allow = recoilMax != null && gun.recoilV > 0 ?
    Math.trunc(((recoilMax + 0.5) / gun.recoilV - 1) * 100 * U) + 1 : Infinity;
  function ok(p) {
    const {ergo, recoilV} = stats(gun, p);
    return (ergoMin == null || ergo >= ergoMin - 1e-9) && (recoilMax == null || recoilV <= recoilMax) &&
      (budget == null || p.cost + (gun.price?.price ?? 0) <= budget);
  }
  const frontFor = fronts(ctx, need, allow, ok);
  let start = currentPoint(ctx, current);
  if (start && (!ok(start.p) || !treeOK(ctx, current) || firstClash(ctx, current))) start = null;
  const started = now(), candidates = [];
  let exact = true;
  for (const [i, goal] of GOALS.entries()) {
    const deadline = started + TIME_LIMIT * scale * (i + 1) / GOALS.length;
    const result = search(ctx, frontFor, compareGoal[goal], start, deadline);
    exact &&= result.exact;
    if (result.best) candidates.push(candidate(ctx, goal, result.best));
  }
  if (candidates.length) return {found: true, exact, candidates};
  const near = closest(ctx, options, CLOSEST_LIMIT * scale);
  return {found: false, exact: exact && near.exact, candidates: near.candidates};
}

export function front_2d(detail, options = {}, scale = 1) {
  const deadline = now() + RANGE_LIMIT * scale;
  try {
    const ctx = context(detail, options);
    const solver = new Solver(ctx, new Set(), false, deadline);
    const pairs = new Map();
    for (const p of solver.itemFront(ctx.gun.slots, ctx.gun.id, -Infinity, Infinity)) {
      const {ergo, recoilV} = stats(ctx.gun, p);
      pairs.set(ergo + "/" + recoilV, [ergo, recoilV]);
    }
    return [...pairs.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  } catch (error) {
    if (error !== TIMEOUT) throw error;
    return [];
  }
}
