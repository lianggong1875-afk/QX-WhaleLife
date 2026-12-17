"""Chromium checks actual QX module, with temporary SQLite and localhost HTTP fixture only."""
import os
import shutil
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
native_project, native_host = os.getenv("QX_HOME_PROJECT"), os.getenv("QX_HOME_HOST")
assert bool(native_project) == bool(native_host), "supply both native fixture checkouts or neither"
command = ["node", str(HERE / ("browser-native-fixture.mjs" if native_project else "browser-fixture.mjs"))]
if native_project:
    command += [native_project, native_host]
with subprocess.Popen(command, stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as child:
    try:
        origin = child.stdout.readline().strip()
        assert origin.startswith("http://127.0.0.1:")
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"),
                                        args=["--no-sandbox"], headless=True)
            page = browser.new_page(viewport={"width": int(os.getenv("QX_VIEWPORT_WIDTH", "880")), "height": 760}, color_scheme=os.getenv("QX_COLOR_SCHEME", "light"))
            errors = []
            remote = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            def gate(route):
                if route.request.url.startswith(origin + "/"):
                    route.continue_()
                else:
                    remote.append(route.request.url)
                    route.abort()
            page.route("**/*", gate)
            if native_project:
                endpoint = origin + "/plugins/qx-life/home-v10/state"
                assert page.request.post(endpoint, data={"action":"locate"}).status == 401
                assert page.request.post(origin + "/api/login", data={"password":""}).status == 200
            route = "/plugins/qx-life/life.html#ideas" if native_project else "/plugins/qx-life/home-v10/home.html"
            page.goto(origin + route)
            if native_project:
                expect(page.get_by_role("button", name="想做的事", exact=True)).to_have_attribute("aria-pressed", "true")
            ideas = page.locator("[data-ideas],#view-ideas")
            expect(ideas.get_by_role("status")).to_have_text("已打开当前私聊清单。")
            page.locator("#ideas-kind").select_option("todo")
            fixture = "<b>literal only</b>"
            field=page.locator("#ideas-title")
            field.click()
            page.keyboard.insert_text(fixture)
            expect(field).to_have_value(fixture)
            with page.expect_request(lambda r:r.url.endswith("/home-v10/state") and r.method == "POST" and r.post_data_json.get("action")=="add") as added:
                page.get_by_role("button", name="加入").click()
            assert added.value.post_data_json["title"]==fixture
            expect(page.get_by_text(fixture, exact=False)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            expected_bg = "rgb(24, 22, 35)" if os.getenv("QX_COLOR_SCHEME") == "dark" else "rgb(244, 240, 248)"
            if not native_project:
                assert page.locator("body").evaluate("el => getComputedStyle(el).backgroundColor") == expected_bg
            assert page.locator("#ideas-items b").count() == 0
            page.get_by_role("button", name="暂停计划").click()
            expect(page.get_by_role("button", name="恢复计划")).to_be_visible()
            expect(page.get_by_role("button", name="记录计划")).to_have_count(0)
            page.get_by_role("button", name="恢复计划").click()
            expect(ideas.get_by_role("status")).to_have_text("已恢复计划。")
            proof=page.get_by_role("textbox", name="完成说明")
            proof.click()
            page.keyboard.insert_text("手动完成凭据")
            expect(proof).to_have_value("手动完成凭据")
            page.get_by_role("button", name="我确认确实已做").click()
            expect(page.get_by_text("自己确认：手动完成凭据", exact=False)).to_be_visible()
            if native_project:
                assert page.request.post(origin + "/api/session/current", data={"create":True}).status == 200
            else:
                assert page.request.post(origin + "/fixture-switch").status == 204
            page.get_by_role("button", name="暂停计划").click()
            expect(ideas.get_by_role("status")).to_have_text("当前私聊已切换，请刷新。")
            expect(page.get_by_text(fixture, exact=False)).to_have_count(0)
            ideas.get_by_role("button", name="刷新", exact=True).click()
            expect(ideas.get_by_role("status")).to_have_text("已打开当前私聊清单。")
            assert page.locator("#ideas-items li").count() == 0
            if native_project:
                evidence = os.getenv("QX_HOME_EVIDENCE")
                width = page.viewport_size["width"]
                if evidence:
                    page.screenshot(path=str(Path(evidence) / f"ideas-{width}.png"), full_page=True)
                page.get_by_role("button", name="能力", exact=True).click()
                expect(page.locator("#registry-feedback")).to_contain_text("尚未导入自定义插件")
                expect(page.locator("#registry-host-list li").filter(has_text="网上冲浪")).to_contain_text("商店可选")
                expect(page.get_by_role("button", name="NovelAI 绘图", exact=False)).to_be_visible()
                if evidence:
                    page.screenshot(path=str(Path(evidence) / f"capabilities-{width}.png"), full_page=True)
                page.get_by_role("button", name="导入插件", exact=True).click()
                expect(page.get_by_role("heading", name="导入本地插件")).to_be_visible()
                page.get_by_role("button", name="关闭", exact=True).click()
                expect(page.get_by_role("heading", name="导入本地插件")).not_to_be_visible()
                page.locator('[data-capability-entry="novel"]').click()
                expect(page.locator("#studio-tab-novel")).to_have_attribute("aria-selected", "true")
                expect(page.locator("#novel-details")).to_be_visible()
                page.get_by_role("button", name="想做的事", exact=True).click()
                expect(ideas.get_by_role("status")).to_have_text("已打开当前私聊清单。")
                assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            assert not errors, errors
            assert not remote, remote
            browser.close()
    finally:
        child.stdin.close()
        assert child.wait(timeout=10) == 0
print("Chromium home module passed: literal text, persistent pause policy, manual receipt, scope-switch erasure, no external requests")
