"""가짜 Logs만 만들어 윈도 앱과 웹의 끝낸 퀘스트 목록을 비교한다."""

import json
import random
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
BASE = datetime(2024, 2, 9, 13, 10)
MODES = ("pve", "pvp", "season")
PATHS = ("game/start", "game/profile/create", "tutor-game/profile", "prestige/obtain")
BACK = "backend_a.log"
PUSH = "push-notifications.log"


def clock(sec):
    return (BASE + timedelta(seconds=sec)).isoformat(" ", timespec="microseconds")


def request(sec, mode="pve", path="game/start"):
    host = "pvp-season" if mode == "season" else mode
    return f"{clock(sec)}|Request HTTPS https://gw-{host}.escapefromtarkov.com:443/client/{path}.\n"


def note(sec, quest, kind=12, *, mid=None, server=None, header=None, **extra):
    stamp = (BASE + timedelta(seconds=sec if server is None else server)).timestamp()
    suffix = {10: "description", 11: "failMessageText"}.get(kind, "successMessageText")
    message = {"_id": mid, "type": kind, "dt": stamp, "templateId": f"{quest} {suffix}", **extra}
    first = header if header is not None else clock(sec)
    return f"{first}|Got notification | ChatMessageReceived\n" + json.dumps({"message": message}, indent=2) + "\n"


def examples(repeatable):
    yield {
        "log_1": {
            BACK: (request(1, "pvp") + request(2, "season") + request(3, "pvp", "game/mode")
                   + request(5, "pve") + request(6, "pvp").rstrip()),
            PUSH: (note(0, "before", mid="a") + note(1, "pvp", mid="a", server=20)
                   + note(2, "season", mid="a") + note(3, "local", header="?", mid="b")
                   + note(4, "invalid", header="2024-02-31 00:00:00", mid="c")
                   + note(6, "tail", mid="b").rstrip()),
        },
    }
    yield {
        "log_1": {
            BACK: request(10, path=PATHS[3]) + request(1810, path=PATHS[1]),
            PUSH: note(9.999999, "old", mid="a", server=9999) + note(10, "edge", mid="b", server=0),
        },
        "log_2": {BACK: request(1930, path=PATHS[2])},
    }
    yield {
        "LOG_A": {
            "X_BACKEND_A.LOG": request(0, "pvp", PATHS[3]) + request(1801, "pvp", PATHS[1]),
            PUSH: note(1800, "gone", mid="a") + note(1801, "reset", mid="b"),
        },
        "log_b": {BACK: request(1921, "pvp", PATHS[2]) + request(2000, "season", PATHS[1])},
        "log_c": {BACK: request(2120.000001, "season", PATHS[2]), PUSH: note(2121, "late", mid="c")},
        "log_d": {BACK: request(1, "season"), PUSH: note(2, "kept")},
    }
    yield {
        "log_z": {PUSH: note(5, "winner", mid="same") + note(8, "tie", 11, mid="cancel")},
        "log_2": {"X_PUSH-NOTIFICATIONS.LOG": note(3, "earlier", mid="same") + note(4, "file", mid="file"),
                  "b-push-notifications.log": note(8, "tie", mid="set") + note(9, "overwritten", mid="file")},
        "log_10": {PUSH: note(1, "old", mid="same") + note(1, "noId") + note(2, "lastNoId")
                   + note(3, "ordered", 11, mid="later", server=40) + note(4, "ordered", mid="early", server=1)
                   + note(7, "again", mid="start1") + note(8, "again", 10, mid="start2")},
    }
    yield {
        "log_1": {
            BACK: request(1, "season") + request(2, "season", PATHS[3]),
            "backend_b.log": request(1, "pvp"),
            PUSH: (note(1, "pvp", mid="a") + note(2, "season", mid="b")
                   + note(3, "season", 11, mid="c", server=1) + note(4, "after", mid="a")),
        },
        "log_2": {
            BACK: request(0, "season"),
            PUSH: note(1, "filtered", mid="a"),
        },
        "log_3": {
            BACK: request(1, path=PATHS[1]) + request(2, "pvp", PATHS[2]),
            PUSH: note(0, "differentMode") + note(1, "kept", mid="keep"),
        },
    }
    bad = note(0, "broken")[:90] + "\n"
    yield {
        "log_한 글": {
            PUSH: (bad + note(2, "ok", mid="ok") + note(3, "bad", dt=-1) + note(3, "bad", dt=True)
                   + note(4, "bad", mid=1) + note(5, "bad", kind=12.0) + note(6, "bad", templateId="a b c")
                   + "".join(note(7, q, mid=q) for q in sorted(repeatable)) + note(8, "cut")[:-6]),
            "backend_.txt": request(10, path=PATHS[3]),
            "other.log": note(1, "skip"), "sub/" + PUSH: note(1, "skip"),
        },
        "other": {PUSH: note(1, "skip")},
    }


def random_cases():
    rng = random.Random(4105)
    for _ in range(24):
        folders = {}
        for i in range(3):
            files = {}
            for n in range(2):
                mode = rng.choice(MODES)
                files[str(n) + BACK] = "".join(
                    request(rng.randrange(80), mode, rng.choice(PATHS)) for _ in range(5))
                files[str(n) + PUSH] = "".join(
                    note(rng.randrange(100), str(rng.randrange(10)), rng.choice([10, 11, 12]),
                         mid=str(rng.randrange(35)), server=rng.randrange(100)) for _ in range(25))
            folders[f"log_{i}"] = files
        yield folders


def compare(tmp):
    from app import paths
    paths.USER_DIR, paths.CACHE_DIR = tmp / "user", tmp / "cache"
    from app import settings, quest_log

    cases = []
    for number, folders in enumerate([*examples(quest_log.REPEATABLE_TEMPLATES), *random_cases()]):
        logs = tmp / str(number) / "Logs"
        for folder, files in folders.items():
            for name, data in files.items():
                path = logs / folder / name
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_text(data, encoding="utf-8", newline="\r\n" if number % 2 else "\n")
        settings.logs_dir = lambda: logs
        expected = {mode: sorted(quest_log.done_quest_ids(mode)) for mode in MODES}
        cases.append([str(logs), expected])
    subprocess.run(["node", "tools/web_quests.mjs"], cwd=ROOT, check=True,
                   input=json.dumps(cases), text=True)


if __name__ == "__main__":
    folder = ROOT / ".tmp" / "web-quests"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        compare(Path(temp))
    try:
        folder.rmdir()
    except OSError:
        pass  # 다른 실행이 쓰고 있으면 남긴다.
