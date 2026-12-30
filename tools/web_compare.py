"""같은 PvE 원본으로 윈도 앱과 웹의 홈 계산을 비교한다. --raw 폴더 또는 --fake로 오프라인 시험."""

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


def prepare(folder, api):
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
        api._write_json(api._cache_path(name, "pve"), compact)


def cases(catalog, api):
    traders = catalog.traders("en")
    # 실제 총과 프리셋에 붙은 조건을 우선 골라 완료 전후 경로가 달라지게 한다.
    offers = [o for item in api.load("items")["items"].values()
              if set(item.get("types") or []) & {"gun", "preset"}
              for o in item.get("buyFromTrader") or []]
    offers.extend(b for rows in (catalog.barter_index() or {}).values() for b in rows)
    done = list(dict.fromkeys(o["taskUnlock"] for o in offers if isinstance(o, dict) and o.get("taskUnlock")))[:5]
    if not done:
        done = ["test-quest"]
    levels = {
        "default": {},
        "max": {"playerLevel": catalog.max_player_level(), "traders": {t["id"]: t["maxLevel"] for t in traders}},
        "mixed": {"playerLevel": max(1, catalog.max_player_level() // 2),
                  "traders": {t["id"]: i % t["maxLevel"] + 1 for i, t in enumerate(traders)},
                  "favorites": ["a", "a", "b"], "recent": ["b", "a"], "setupModes": ["pve"]},
    }
    for label, user in levels.items():
        for lang in ("ko", "en"):
            for quests in ([], done):
                yield {"case": f"{label}/{lang}/{len(quests)}", "settings": user, "lang": lang, "quests": quests}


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
    api.load = lambda name: api._read_saved(name, "pve")
    folder = args.raw or tmp
    if args.fake:
        subprocess.run(["node", NODE, "--fixture", tmp], check=True)
    elif not args.raw:
        import requests
        for name in api.DATA_FILES:
            with requests.get(f"{api.BASE_URL}/pve/{name}", timeout=api.TIMEOUT_SECONDS) as res:
                res.raise_for_status()
                (tmp / f"{name}.json").write_bytes(res.content)
    prepare(folder, api)
    tests = list(cases(catalog, api))
    run = subprocess.run(["node", NODE, folder], input=json.dumps(tests), stdout=subprocess.PIPE,
                         encoding="utf-8", check=True)
    results = json.loads(run.stdout)
    if len(results) != len(tests):
        raise ValueError("case count")
    count = 0
    for test, actual in zip(tests, results):
        settings.SETTINGS_FILE.parent.mkdir(exist_ok=True)
        settings.SETTINGS_FILE.write_text(json.dumps(test["settings"]), encoding="utf-8")
        catalog._quest["done"] = frozenset(test["quests"])
        expected = catalog.guns(test["lang"])
        expected.pop("quests")
        expected["prices"] = [catalog.best_price(g["routes"]) for g in expected["guns"]]
        for diff in differences(expected, actual, test["case"]):
            if count < 8:
                print(diff)
            count += 1
    print(f"{len(tests)} cases, {len(results[0]['guns'])} guns, {count} differences")
    return int(bool(count))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--raw", type=Path)
    group.add_argument("--fake", action="store_true")
    args = parser.parse_args()
    parent = ROOT / ".tmp"
    parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="web-compare-", dir=parent) as tmp:
        return compare(Path(tmp), args)


if __name__ == "__main__":
    raise SystemExit(main())
