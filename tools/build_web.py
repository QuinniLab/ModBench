"""웹 준비 중 페이지(기본) 또는 웹 앱(--app)과 홈페이지용 소식 파일을 만든다."""

import argparse
import hashlib
import html
import json
import posixpath
import re
import shutil
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
OUTPUT = ROOT / "build" / "web"
DESTINATION = OUTPUT / "ModBench"
# 게임 사진은 데이터의 iconLink·gridImageLink·image512pxLink 주소를 사용한다.
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; "
       "connect-src 'self' https://json.tarkov.dev; img-src 'self' https://assets.tarkov.dev; "
       "object-src 'none'; base-uri 'none'; form-action 'none'")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def release_info():
    # 윈도 앱과 같은 버전·정렬·언어 대체 규칙. 미래 버전이나 홈페이지 전용 항목은 넣지 않는다.
    source = (ROOT / "app/version.py").read_text(encoding="utf-8")
    version, = re.findall(r'^VERSION = "([^"]+)"$', source, flags=re.M)
    plain = version.removesuffix("-dev")

    def numbers(text):
        return tuple(map(int, text.split(".")))

    rows = read_json(WEB / "release_notes.json")  # 웹용 글 (홈페이지 news.json 은 data/ 것)
    valid = [key for key, row in rows.items() if isinstance(row, dict)
             and re.fullmatch(r"\d{1,4}(\.\d{1,4}){1,3}", key) and numbers(key) <= numbers(plain)]
    notes = {"ko": [], "en": []}
    for key in sorted(valid, key=numbers, reverse=True):
        row = rows[key]
        for lang in notes:
            for fallback in dict.fromkeys((lang, "en", "ko")):
                lines = row.get(fallback)
                if not isinstance(lines, list):
                    continue
                lines = [line.strip() for line in lines if isinstance(line, str) and line.strip()]
                if lines:
                    entry = {"version": key, "lines": lines}
                    if isinstance(row.get("date"), str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["date"]):
                        entry["date"] = row["date"]
                    notes[lang].append(entry)
                    break
    return {"version": version, "plain": plain, "notes": notes}


def make_news(site, releases):
    versions = []
    for version, entry in releases.items():
        if not re.fullmatch(r"\d+\.\d+\.\d+", version):
            continue
        # 예전 배포에는 홈페이지용 항목이 없을 수 있다.
        if not isinstance(entry, dict) or not ("home_en" in entry or "home_ko" in entry):
            continue
        for key in ("home_en", "home_ko"):
            lines = entry.get(key)
            if not isinstance(lines, list) or not 1 <= len(lines) <= site["newsMaxLines"]:
                raise ValueError(f"{version} {key}: 1~{site['newsMaxLines']}줄 필요")
            for line in lines:
                if not isinstance(line, str) or not line.strip() or line.splitlines() != [line]:
                    raise ValueError(f"{version} {key}: 비어 있거나 줄바꿈이 있는 줄")
                if key == "home_en" and len(line) > site["newsEnMaxChars"]:
                    raise ValueError(f"{version} {key}: {site['newsEnMaxChars']}자 초과: {line!r}")
        versions.append(version)

    if not versions:
        raise ValueError("release_notes.json에 홈페이지용 소식이 없음")
    version = max(versions, key=lambda value: tuple(map(int, value.split("."))))
    entry = releases[version]
    return {
        "schema": 1,
        "version": version,
        "date": entry["date"],
        "news": {"en": entry["home_en"], "ko": entry["home_ko"]},
        "intro": site["intro"],
        "download": site["download"],
        "webReady": site["webReady"],
    }


def home_markup(base):
    # 윈도 앱의 구간 경계를 확인하면서 가져온다. 틀이 바뀌면 조용히 빈 화면을 만들지 않는다.
    source = (ROOT / "app/templates/index.html").read_text(encoding="utf-8")

    def section(start, end):
        if source.count(start) != 1:
            raise ValueError(start)
        pos = source.index(start)
        result = source[pos:source.index(end, pos) + len(end)]
        if result.count(start.split()[0]) != 1:
            raise ValueError(end)
        return result

    header = section("<header", "</header>")
    header = header.replace(section('<button type="button" class="btn" id="alertsFile"', "</button>"), "")
    header = header.replace('<header class="topbar">', '''<header class="topbar">
    <a class="site-link" id="siteLink" href="https://quinnilab.dev/tarkov/modbench">[[web.homeLink]]</a>''', 1)
    home = section('<main id="home"', "</main>")
    home = home.replace('<main id="home">', '''<main id="home">
    <section id="questPermission" class="quest-permission" hidden>
      <div class="permission-text" role="status">
        <p class="q-state warn">[[web.permission]]</p>
        <p class="set-help">[[web.visitPermission]]</p>
      </div>
      <button type="button" class="btn bar-ctl" id="questAllow">[[web.allow]]</button>
    </section>''', 1)
    build = section('<main id="build" hidden>', "</main>")
    recommend = section('<button type="button" class="btn bar-ctl primary" id="bRecommend">', "</button>")
    if recommend not in build:
        raise ValueError("bRecommend")
    rec_dialog = section('<dialog class="settings rec" id="recDialog"', "</dialog>")
    settings = section('<dialog class="settings" id="settings"', "</dialog>")
    whats_new = section('<dialog class="settings setup whats-new"', "</dialog>")
    setup = section('<dialog class="settings setup" id="setupDialog"', "</dialog>")
    mini = section('<dialog class="settings mini"', "</dialog>")
    footer = section("<footer", "</footer>")
    markup = "\n".join([header, home, build, settings, setup, whats_new, rec_dialog, mini, footer])
    for element in ("brand", "search", "progressChip", "settingsBtn", "recent", "types", "sort", "onlyBuyable",
                    "count", "grid", "setClose", "setGeneral", "setProgress", "setupStart", "setupBody",
                    "dataMsg", "refreshBtn", "builds", "bBack", "bSave", "bShare", "bReset", "bClear", "bBody", "bTree", "bPick",
                    "bTitle", "bSavedName", "bMsg", "bImg", "bStats", "bInfo", "bSum",
                    "bRecommend", "recDialog", "recTitle", "recClose", "recBody",
                    "modeSwitch", "alertsBtn", "alertsPop", "alertsActions", "alertsCopy", "alertsAck",
                    "setAbout", "whatsNew", "whatsNewBody", "whatsNewTitle", "whatsNewOk",
                    "miniDialog", "miniClose", "miniTitle", "miniBody", "siteLink", "questPermission", "questAllow"):
        if markup.count(f'id="{element}"') != 1:
            raise ValueError(element)
    markup = re.sub(r"<!--.*?-->", "", markup, flags=re.S)
    markup = re.sub(r"{{ static_url\('([\w./-]+)'\) }}", base + r"static/\1", markup)
    return re.sub(r"{{ t\('([\w.]+)'\) }}", r"[[\1]]", markup)


def web_scripts():
    # 윈도 전용 구간은 빌드 때 뺀다. 기준 줄이 바뀌면 조용히 남겨 두지 않고 빌드를 멈춘다.
    def replace_between(text, start, end, replacement=""):
        if text.count(start) != 1:
            raise ValueError(start)
        pos = text.index(start)
        return text[:pos] + replacement + text[text.index(end, pos + len(start)):]

    static = ROOT / "app/static"
    updates = (static / "update.js").read_text(encoding="utf-8")
    updates = updates[updates.index("const whatsNew = "):]
    alerts = (static / "alerts.js").read_text(encoding="utf-8")
    alerts = replace_between(alerts, "async function openReportFolder", "function linkButton")
    alerts = replace_between(alerts, '$("alertsFile").onclick', '$("alertsAck").onclick')
    alerts = replace_between(alerts, "// 신고 내용: 버전", "async function reportText")
    alerts = alerts.replace('windows: info.windows || "-"', "browser: info.browser")
    alerts = alerts.replace("  const [info, about] =", "  await pollAlerts();\n  const [info, about] =")
    # 모듈이 사전과 API를 연결한 뒤에만 버튼을 그린다. 언어 변경 때도 다시 그린다.
    alerts = replace_between(alerts, "// ---------- 시작 ----------", "  actions.prepend", """
function renderAlertLinks() {
  const actions = $("alertsActions");
  actions.replaceChildren($("alertsCopy"));
""")
    alerts = alerts[:alerts.index("\npollAlerts();")]
    script = (static / "settings.js").read_text(encoding="utf-8")
    script = replace_between(script, "const REPO_URL =", "const REOPEN_KEY =")
    script = replace_between(script, '  const file = el("button", "btn", t("alerts.openFile"))', "  const actions")
    script = script.replace(", copy, file);", ", copy);")
    script = replace_between(script, "  version.append(line,", "\n", "  version.append(line);")
    script = replace_between(script, "  drawUpdateSettings();", "\n")
    if "browser: info.browser" not in alerts or "copy, file" in script or "alertsFile" in alerts:
        raise ValueError("alerts.js / settings.js")
    return {"static/alerts.js": alerts, "static/update.js": updates, "static/settings.js": script}


def make_app(base):
    markup = home_markup(base)
    bundles = {}
    for lang in ("ko", "en"):
        bundle = read_json(ROOT / "app/i18n" / f"{lang}.json")
        bundle["web"] = read_json(WEB / "i18n/home" / f"{lang}.json")
        bundle["settings"]["langAuto"] = bundle["web"]["auto"]
        bundle["settings"]["chipHint"] = bundle["web"]["chipHint"]
        web = bundle["web"]
        bundle["whatsNew"]["historyHelp"] = web["historyHelp"]
        alerts = bundle["alerts"]
        alerts.update(noLogFiles=web["noLogFiles"], reportTemplate=web["reportTemplate"])
        for key in ("openFile", "openFailed"):
            del alerts[key]
        del bundle["update"]
        codes = alerts["codes"]
        del codes["UPD-01"]
        codes["DATA-01"]["body"] = web["dataError"]
        codes["SAVE-01"] = {"title": web["readTitle"], "body": web["readError"]}
        codes["SAVE-02"] = {"title": web["writeTitle"], "body": web["writeError"]}
        codes["ERR"]["body"] = web["screenError"]
        for key in re.findall(r"\[\[([\w.]+)\]\]", markup):
            text = bundle
            for part in key.split("."):
                text = text[part]
            if not isinstance(text, str):
                raise ValueError(key)
        bundles[lang] = bundle
    def labels(lang):
        return {key: set(re.findall(r"\{\w+\}", text)) for key, text in bundles[lang]["web"].items()}

    if labels("ko") != labels("en"):
        raise ValueError("웹 홈 ko/en 사전 이름표 다름")
    payload = {"dictionaries": bundles, "base": base, **release_info(),
               "corrections": read_json(ROOT / "data/corrections.json")}
    page = (WEB / "home.html").read_text(encoding="utf-8")
    page = page.replace("{{HOME}}", markup).replace("{{BASE}}", base).replace("{{CSP}}", CSP)
    assets = {name: WEB / name for name in ("home.css", "report.js", "start.mjs", "data.mjs", "cache.mjs", "catalog.mjs", "settings.mjs",
                                           "recommend.mjs", "recommend-worker.mjs", "recommend-request.mjs",
                                           "quest-log.mjs", "quest-worker.mjs", "quest-source.mjs")}
    for name in ("i18n.js", "home.js", "builder.js", "mode.js", "builds.js", "recommend.js", "style.css", "icons/ModBench.svg", "icons/favicon.svg",
                 "quinni/quinni-thumbs.png", "quinni/quinni-avatar.png", "quinni/quinni-wave.png",
                 "quinni/quinni-hello.png", "quinni/quinni-error.png", "quinni/quinni-empty.png", "quinni/quinni-chibi.png"):
        assets["static/" + name] = ROOT / "app/static" / name
    # 웹은 언어를 바꿀 때 메모리의 레벨·즐겨찾기도 보존하도록 새로고침 없이 다시 그린다.
    generated = web_scripts()
    if page.count("{{SCRIPTS}}") != 1 or "{{" in page.replace("{{PAGE_DATA}}", "").replace("{{SCRIPTS}}", ""):
        raise ValueError("웹 홈에 채우지 않은 부분이 있음")
    page = page.replace("{{PAGE_DATA}}", json.dumps(payload, ensure_ascii=False).replace("<", "\\u003c"))
    script = generated["static/settings.js"]
    reopen = """
{
  const reopen = sessionStorage.getItem(REOPEN_KEY);
  if (reopen) {
    sessionStorage.removeItem(REOPEN_KEY);
    openSettings(reopen);
  }
}"""
    if not script.rstrip().endswith(reopen):
        raise ValueError("settings.js")
    script = script.rstrip().removesuffix(reopen)
    script, removed = re.subn(
        r'^        sessionStorage\.setItem\(REOPEN_KEY, "general"\);\n(?:        //.*\n)*'
        r'        if \(location\.search\) location\.replace\(location\.pathname \+ location\.hash\);\n'
        r'        else location\.reload\(\);\n(?=      } catch)', "", script, flags=re.M)
    if removed != 1:
        raise ValueError("settings.js")
    script, removed = re.subn(r"^const REOPEN_KEY = .*\n", "", script, flags=re.M)
    if removed != 1 or "REOPEN_KEY" in script or 'await api("/api/settings", { lang: code });' not in script:
        raise ValueError("settings.js")
    generated["static/settings.js"] = script + "\n"
    return page, assets, generated


# JS import·worker URL, CSS url, HTML src/href의 고정 파일 주소를 같은 방식으로 찾는다.
# 쿼리·조각이 붙은 주소도 파일 자체의 경로와 나누어 처리한다.
REFERENCE = re.compile(r"""(?P<quote>["'`])(?P<path>[^\s"'`<>]+\.(?:m?js|css)(?:[?#][^\s"'`<>]*)?)(?P=quote)""")
CSS_URL = re.compile(r"""url\(\s*(?P<path>[^\s"'`()]+\.(?:m?js|css)(?:[?#][^\s"'`()]+)?)\s*\)""")
HTML_REFERENCE = re.compile(r"""\b(?:src|href)\s*=\s*(?P<quote>["']?)(?P<path>[^\s"'`<>]+\.(?:m?js|css)(?:[?#][^\s"'`<>]*)?)(?P=quote)(?=[\s>])""")


def hash_assets(page, assets, generated):
    # 텍스트는 LF로 읽고 실제 내보낼 UTF-8 바이트를 해시한다. 그림은 원본 그대로 복사한다.
    scripts = {name: asset.read_text(encoding="utf-8") for name, asset in assets.items()
               if name.endswith((".js", ".mjs", ".css"))}
    scripts.update(generated)
    names, contents, visiting = {}, {}, set()

    def reference(source, address, resolve):
        parts = re.split(r"(?=[?#])", address, maxsplit=1)
        relative = parts[0]
        suffix = parts[1] if len(parts) > 1 else ""
        folder = posixpath.dirname(source) or "."
        target = posixpath.normpath(posixpath.join(folder, relative))
        if target not in scripts:
            raise ValueError(f"{source}: 파일 참조를 찾을 수 없음: {address}")
        path = posixpath.relpath(resolve(target), folder)
        return (path if path.startswith("../") else "./" + path) + suffix

    def rewrite(text, source, patterns):
        def replace(match):
            address = match["path"]
            return match.group().replace(address, reference(source, address, hashed), 1)

        for pattern in patterns:
            text = pattern.sub(replace, text)
        return text

    def hashed(name):
        if name in names:
            return names[name]
        if name in visiting:
            raise ValueError(f"순환 파일 참조: {name}")
        visiting.add(name)
        data = rewrite(scripts[name], name, (REFERENCE, CSS_URL)).encode("utf-8")
        stem, suffix = posixpath.splitext(name)
        output = f"{stem}.{hashlib.sha256(data).hexdigest()[:8]}{suffix}"
        names[name] = output
        contents[output] = data
        visiting.remove(name)
        return output

    for name in scripts:
        hashed(name)
    page = rewrite(page, "index.html", (HTML_REFERENCE,))
    # 오류 기록은 해시가 붙은 실제 URL을 알아야 한다.
    page = page.replace("{{SCRIPTS}}", " ".join("./" + names[name] for name in scripts if name.endswith((".js", ".mjs"))))

    # 다시 훑어 모든 코드 파일 참조가 실제 출력 파일을 가리키는지 확인한다.
    def verify(text, source, patterns):
        for pattern in patterns:
            for match in pattern.finditer(text):
                path = re.split(r"[?#]", match["path"], maxsplit=1)[0]
                target = posixpath.normpath(posixpath.join(posixpath.dirname(source), path))
                if target not in contents or not path.startswith(("./", "../")):
                    raise ValueError(f"{source}: 바뀌지 않은 파일 참조: {match['path']}")

    verify(page, "index.html", (HTML_REFERENCE,))
    for name, data in contents.items():
        verify(data.decode("utf-8"), name, (REFERENCE, CSS_URL))
    images = {name: asset for name, asset in assets.items() if name not in scripts}
    return page, images, contents


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--app", action="store_true")
    args = parser.parse_args()
    try:
        site = read_json(WEB / "site.json")
        dictionaries = {lang: read_json(WEB / "i18n" / f"{lang}.json") for lang in ("ko", "en")}
        if dictionaries["ko"].keys() != dictionaries["en"].keys():
            raise ValueError("ko/en 사전 이름표 다름")
        news = make_news(site, read_json(ROOT / "data" / "release_notes.json"))
        base = site["base"]
        if base != "./":
            raise ValueError("base는 ./ 상대 경로여야 함")
        # JSON 속 HTML 종료 태그와 스크립트 시작 구문을 막는다.
        payload = json.dumps({"site": site, "dictionaries": dictionaries, "news": news}, ensure_ascii=False)
        payload = payload.replace("<", "\\u003c")
        page = (WEB / "index.html").read_text(encoding="utf-8")
        page = page.replace("{{BASE}}", html.escape(base, quote=True)).replace("{{PAGE_DATA}}", payload).replace("{{CSP}}", CSP)
        assets = [WEB / "style.css", WEB / "app.js",
                  ROOT / "app/static/icons/ModBench.svg", ROOT / "app/static/icons/favicon.svg",
                  ROOT / "app/static/quinni/quinni-hello.png"]
        assets = {asset.name: asset for asset in assets}
        generated = {}
        if args.app:
            page, assets, generated = make_app(base)
        for asset in assets.values():
            if not asset.is_file():
                raise ValueError(f"필요한 파일 없음: {asset.name}")
        page, assets, contents = hash_assets(page, assets, generated)
        if not args.check:
            output = DESTINATION
            output.mkdir(parents=True, exist_ok=True)
            (output / "index.html").write_text(page, encoding="utf-8")
            (output / "news.json").write_text(json.dumps(news, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            for name, asset in assets.items():
                (output / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(asset, output / name)
            for name, data in contents.items():
                (output / name).parent.mkdir(parents=True, exist_ok=True)
                (output / name).write_bytes(data)
        print(f"OK: 웹 소식 {news['version']}")  # i18n-ok
        return 0
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"웹 빌드 실패: {exc}")  # i18n-ok
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
