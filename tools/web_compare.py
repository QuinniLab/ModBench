"""같은 원본으로 홈·조립·공유·설정 또는 추천을 비교한다. --raw 폴더 또는 --fake로 오프라인 시험."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NODE = Path(__file__).with_suffix(".mjs")
sys.path.insert(0, str(ROOT))


def raw_file(folder, name):
    for suffix in (".json", ""):
        path = folder / (name + suffix)
        if path.is_file():
            return path
    return None


def prepare(folder, api, source_name):
    for name in api.DATA_FILES:
        source = raw_file(folder, name)
        if not source:
            if name in api.OPTIONAL_FILES:
                continue
            raise FileNotFoundError(name)
        body = json.loads(source.read_text(encoding="utf-8-sig"))
        data = body["data"] if isinstance(body, dict) and "data" in body else body
        api._validate(name, data)
        compact = api._compact(name, data)
        api._validate(name, compact)
        api._write_json(api._cache_path(name, source_name), compact)


def cases(catalog, api):
    traders = catalog.traders("en")
    # 총·부품 양쪽에서 실제 조건을 골라 완료 전후 경로가 달라지게 한다.
    def unlocks(types):
        return [o["taskUnlock"] for item in api.load("items")["items"].values()
                if set(item.get("types") or []) & types for o in item.get("buyFromTrader") or []
                if isinstance(o, dict) and o.get("taskUnlock")]

    trades = [b["taskUnlock"] for rows in (catalog.barter_index() or {}).values() for b in rows if b.get("taskUnlock")]
    guns, mods = unlocks({"gun", "preset"}), unlocks({"mods"})
    done = list(dict.fromkeys(guns[:2] + mods[:2] + trades + guns + mods))[:5]
    if not done:
        done = ["test-quest"]
    levels = {
        "default": {},
        "max": {"playerLevel": catalog.max_player_level(), "traders": {t["id"]: t["maxLevel"] for t in traders}},
        "mixed": {"playerLevel": max(1, catalog.max_player_level() // 2),
                  "traders": {t["id"]: i % t["maxLevel"] + 1 for i, t in enumerate(traders)},
                  "favorites": ["a", "a", "b"], "recent": ["b", "a"], "setupModes": ["pve"],
                  "partFavorites": ["a", "b", "a"], "builds": [sample_build()]},
    }
    for label, user in levels.items():
        for lang in ("ko", "en"):
            for quests in ([], done):
                yield {"case": f"{label}/{lang}/{len(quests)}", "settings": user, "lang": lang, "quests": quests}


def sample_build():
    return {"id": "ab", "name": " Test\t1\n", "gun": "a" * 24, "code": "MB1-a_-", "saved": 1.25}


def storage_cases(settings):
    good = sample_build()
    entries = [None, False, [], {}, good]
    for key, values in {
        "id": ["", "AF", "0" * 64, "a" * 65, 12, None],
        "gun": ["", "z", False, "a" * 65],
        "name": [None, "\t \n", "\x00A\x7fB", "\u0085ABC\u00a0", "😀" * 39 + "한글"],
        "code": ["", "MB1-", "MB1-?", "MB1-a\n", "MB2-" + "a" * 6000, "MB1-" + "a" * 6001, 3],
        "saved": [False, True, -1, 0, "1", None],
    }.items():
        entries.extend({**good, key: v} for v in values)
    many = [{**good, "id": f"{i:x}"} for i in range(settings.BUILDS_MAX + 1)]
    users = [None, [], {}, {"builds": entries, "partFavorites": [None, 3, "a", "a", "", "b", "x" * 65]},
             {"builds": {}, "partFavorites": "a"}, {"builds": [good, {**good, "name": "B"}]},
             {"playerLevel": False, "traders": {"a": 2}, "recent": ["a"], "favorites": ["b"], "lang": "en"},
             {"builds": many, "partFavorites": [str(i) for i in range(settings.PART_FAVORITES_MAX + 1)]}]
    return ({"entries": entries, "users": users},
            {"entries": [settings.valid_build(b) for b in entries],
             "users": [settings._view(settings._clean(u)) for u in users]})


def differences(a, b, path):
    if isinstance(a, dict) and isinstance(b, dict):
        for key in sorted(a.keys() | b.keys()):
            if key not in a or key not in b:
                yield f"{path}.{key}: {'web' if key in a else 'python'} missing"
            else:
                yield from differences(a[key], b[key], f"{path}.{key}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            yield f"{path}: length {len(a)} != {len(b)}"
        for i, (left, right) in enumerate(zip(a, b)):
            yield from differences(left, right, f"{path}[{i}]")
    elif a != b or isinstance(a, bool) != isinstance(b, bool):
        yield f"{path}: {repr(a)[:140]} != {repr(b)[:140]}"


def compare(tmp, args):
    # 모듈이 경로 상수를 정하기 전에 격리한다. 선택 파일이 없을 때도 자동 다운로드하지 않는다.
    from app import paths
    paths.CACHE_DIR = tmp / "cache"
    paths.USER_DIR = tmp / "user_data"
    from app import catalog, settings, tarkov_api as api
    api.load = lambda name: api._read_saved(name, args.source)
    folder = args.raw or tmp
    if args.fake:
        subprocess.run(["node", NODE, "--fixture", tmp], check=True)
    elif not args.raw:
        import requests
        for name in api.DATA_FILES:
            with requests.get(f"{api.BASE_URL}/{args.source}/{name}", timeout=api.TIMEOUT_SECONDS) as res:
                res.raise_for_status()
                (tmp / f"{name}.json").write_bytes(res.content)
    prepare(folder, api, args.source)
    tests = list(cases(catalog, api))
    if args.source == "regular":
        for test in tests:
            mode = "pvp" if test["lang"] == "ko" else "season"
            user = test["settings"]
            test["settings"] = {**user, "mode": mode, "modeLevels": {mode: user}, "playerLevel": 1, "traders": {}}
    if args.recommend:
        from tools.web_recommend import compare_recommendations
        return compare_recommendations(catalog, settings, tests, args, differences)
    # 한 총씩 양쪽 자료를 대조한다. 같은 결과는 다시 전송하지 않아 큰 부품 목록을 쌓지 않는다.
    count = details = shares = changed = 0
    fixed = {}

    def check(label, request, expected):
        nonlocal count, shares, changed
        process.stdin.write(json.dumps([request, expected], ensure_ascii=False, separators=(",", ":")) + "\n")
        process.stdin.flush()
        result = json.loads(process.stdout.readline())
        shares += result.get("shares", 0)
        changed += result.get("changed", 0)
        if result.get("changed") == 0 and request["lang"] == "en":
            fixed[expected["gun"]["id"]] = expected["gun"]["name"]
        problems = result.get("errors", [])
        if "actual" in result:
            problems.extend(differences(expected, result["actual"], label))
        for diff in problems:
            if count < 8:
                print(label, diff)
            count += 1

    with subprocess.Popen(["node", NODE, folder], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding="utf-8") as process:
        check("settings", *storage_cases(settings))
        settings.SETTINGS_FILE.parent.mkdir(exist_ok=True)
        for test in tests:
            settings.SETTINGS_FILE.write_text(json.dumps(test["settings"]), encoding="utf-8")
            catalog._quest["done"] = frozenset(test["quests"])
            expected = catalog.guns(test["lang"])
            expected.pop("quests")
            expected["prices"] = [catalog.best_price(g["routes"]) for g in expected["guns"]]
            check(test["case"], test, expected)
            for gun in expected["guns"]:
                gid = gun["id"]
                check(test["case"] + "/" + gid, {"gun": gid, "lang": test["lang"]}, catalog.gun_detail(gid, test["lang"]))
                details += 1
        process.stdin.close()
        if process.wait() != 0:
            raise RuntimeError("node")
    if fixed:
        print("No changeable part:", ", ".join(fixed.values()))
    print(f"{len(tests)} cases, {len(expected['guns'])} guns, {details} details, "
          f"{shares} shares ({changed} modified), {count} differences")
    return int(bool(count))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--raw", type=Path)
    group.add_argument("--fake", action="store_true")
    parser.add_argument("--source", choices=("pve", "regular"), default="pve")
    parser.add_argument("--recommend", action="store_true", help="추천·막대 범위 비교와 속도 측정")
    parser.add_argument("--guns", type=int, help="추천 시험에서 앞 N개 총만 사용")
    parser.add_argument("--jobs", type=int, default=1, help="추천 시험 병렬 작업 수")
    parser.add_argument("--scale", type=int, default=10, help="정답 비교 때만 늘리는 시간 배수")
    args = parser.parse_args()
    if args.jobs < 1 or args.scale < 1 or (args.guns is not None and args.guns < 1):
        parser.error("--guns, --jobs, --scale must be positive")
    parent = ROOT / ".tmp"
    parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="web-compare-", dir=parent) as tmp:
        return compare(Path(tmp), args)


if __name__ == "__main__":
    raise SystemExit(main())
