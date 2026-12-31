"""web_compare.py --recommend [--guns N] [--jobs N] [--scale N] 전용 비교."""

from concurrent.futures import ProcessPoolExecutor, as_completed
import json
from pathlib import Path
from statistics import mean
import subprocess
from time import perf_counter

from app import recommend as rec


NODE = Path(__file__).with_suffix(".mjs")
LIMITS = rec.TIME_LIMIT, rec.RANGE_LIMIT, rec.CLOSEST_LIMIT


def default_build(detail):
    # 조립 화면 fillDefault처럼 기본 부품을 앞에서부터 한 개씩 쓴다.
    pool = [pid for pid in detail["defaultParts"] if pid in detail["parts"]]
    current = {}

    def fill(item, path):
        for slot in item["slots"]:
            pid = next((x for x in pool if x in slot["allowed"]), None)
            if pid is not None:
                pool.remove(pid)
                child = path + "/" + slot["id"]
                current[child] = pid
                fill(detail["parts"][pid], child)

    fill(detail["gun"], detail["gun"]["id"])
    return current


def scenarios(detail, current):
    # 막대 끝선 한가운데의 한 점에 두 조건을 맞춘다. 끝선이 없으면 기본 총으로 시험한다.
    gun = detail["gun"]
    front = rec.front_2d(detail, current=current)
    e, r = front[len(front) // 2] if front else (gun["ergo"], gun["recoilV"])
    locks = {}
    if current:
        path = max(current, key=lambda p: p.count("/"))
        locks[path] = current[path]
    for slot in gun["slots"]:
        path = gun["id"] + "/" + slot["id"]
        if path not in current and not slot["required"]:
            locks[path] = None
            break
    return {
        "open": {},
        "tight": {"ergoMin": e, "recoilMax": r},
        "impossible": {"ergoMin": 1000, "recoilMax": 0},
        "budget": {"budget": 300000},
        "locked": {"locks": locks},
        "all": {"onlyBuyable": False},
    }


def benchmark(detail, current):
    start = perf_counter()
    rec.front_2d(detail, current=current)
    middle = perf_counter()
    answer = rec.recommend(detail, current=current)
    return {"range": middle - start, "recommend": perf_counter() - middle, "exact": answer["exact"]}


def run_gun(details, scale):
    # 한 작업 안에서만 시간 제한을 바꾼다. 원본과 사용자 설정은 부모의 임시 폴더에서만 읽는다.
    current = default_build(details["max"])
    speed = benchmark(details["max"], current)
    expected, requests = {}, {}
    try:
        rec.TIME_LIMIT, rec.RANGE_LIMIT, rec.CLOSEST_LIMIT = (value * scale for value in LIMITS)
        for level, detail in details.items():
            tests = scenarios(detail, current)
            requests[level] = tests
            for name, options in tests.items():
                common = dict(current=current, locks=options.get("locks"), only_buyable=options.get("onlyBuyable", True))
                front = rec.front_2d(detail, **common)
                answer = rec.recommend(detail, options.get("ergoMin"), options.get("recoilMax"),
                                       options.get("budget"), **common)
                expected[level + "/" + name] = {"front": front, **answer}
            # 파이썬 내부의 집합 캐시는 보내지 않는다.
            detail.pop("_partners", None)
    finally:
        rec.TIME_LIMIT, rec.RANGE_LIMIT, rec.CLOSEST_LIMIT = LIMITS
    payload = {"details": details, "current": current, "tests": requests, "scale": scale}
    result = subprocess.run(["node", NODE], input=json.dumps(payload, ensure_ascii=False), encoding="utf-8",
                            stdout=subprocess.PIPE, check=True)
    actual = json.loads(result.stdout)
    return speed, actual["speed"], expected, actual["answers"]


def minimal(detail):
    # 실제로 쓰는 칸만 자식 프로세스로 보낸다. 부품과 자리 순서는 그대로 둔다.
    keys = ("slots", "categories", "conflicts", "buy", "price", "capacity", "ergo", "recoil")
    return {"gun": detail["gun"], "defaultParts": detail["defaultParts"],
            "parts": {pid: {key: part[key] for key in keys} for pid, part in detail["parts"].items()}}


def compare_recommendations(catalog, settings, tests, args, differences):
    settings.SETTINGS_FILE.parent.mkdir(exist_ok=True)
    guns = catalog.guns("en")["guns"][:args.guns]
    if not guns:
        raise ValueError("no guns")
    groups = {gun["id"]: {} for gun in guns}
    for level in ("default", "max"):
        user = next(t["settings"] for t in tests if t["case"] == level + "/en/0")
        settings.SETTINGS_FILE.write_text(json.dumps(user), encoding="utf-8")
        for gid, details in groups.items():
            details[level] = minimal(catalog.gun_detail(gid, "en"))

    timings = {"Python": [], "Node": []}
    total = diff_count = exact = closest = 0
    partial = []
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        # 부품이 많은 총부터 분배해 맨 끝에 느린 총 하나만 남지 않게 한다.
        order = sorted(groups, key=lambda gid: -len(groups[gid]["max"]["parts"]))
        futures = {pool.submit(run_gun, groups[gid], args.scale): gid for gid in order}
        for i, future in enumerate(as_completed(futures), 1):
            gid = futures[future]
            py, js, expected, actual = future.result()
            timings["Python"].append(py)
            timings["Node"].append(js)
            for case, left in expected.items():
                right = actual[case]
                label = gid + "/" + case
                total += 1
                if left["exact"] and right["exact"]:
                    exact += 1
                    closest += int(any(c["goal"] == "closest" for c in left["candidates"]))
                else:
                    partial.append((label, left["exact"], right["exact"]))
                    # 시간 안에 찾은 임시 답은 서로 달라도 오답으로 세지 않는다. 막대는 계속 비교한다.
                    left, right = left["front"], right["front"]
                for diff in differences(left, right, label):
                    if diff_count < 8:
                        print(diff, flush=True)
                    diff_count += 1
            if i % 10 == 0:
                print(f"{i}/{len(guns)} guns, {diff_count} differences", flush=True)
    print(f"{len(guns)} guns, {total} cases (limits x{args.scale}), {exact} exact ({closest} closest), "
          f"{len(partial)} incomplete, {diff_count} differences")
    for label, py, js in partial:
        print(f"{label} exact: Python={py} Node={js}")
    for engine, rows in timings.items():
        print(f"{engine} (default limits, max/open): {sum(not row['exact'] for row in rows)} not exact")
        for kind in ("range", "recommend"):
            times = [row[kind] for row in rows]
            print(f"  {kind}: avg {mean(times):.4f}s, max {max(times):.4f}s")
    return int(bool(diff_count or partial))
