"""Offline smoke tests of the actual WebView document. No Spotify or profile access."""
from pathlib import Path
import unittest
import sys

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

WINDOWS = Path(__file__).resolve().parents[1] / "windows"


@unittest.skipUnless(sys.platform == 'win32' and sync_playwright, "Install Playwright to run the Windows UI checks")
class WindowsUI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        engine = sync_playwright().start()
        cls.addClassCleanup(engine.stop)
        cls.browser = engine.chromium.launch(channel="msedge")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = self.browser.new_page(viewport={"width": 530, "height": 720})
        self.addCleanup(self.page.close)
        self.page.set_default_timeout(2000)
        self.page.evaluate("window.ipc = {postMessage: m => window.last = JSON.parse(m)}")
        html = (WINDOWS / "src/app.html").read_text(encoding="utf8")
        self.page.set_content(html.replace("__ZONES__", (WINDOWS / "zones.json").read_text()))
        self.page.evaluate("""receive({settings:{mode:'',country:'Egypt',city:'Cairo',
            zone:'Africa/Cairo',before:'1',after:'5',method:'5',client:'',enabled:false}})""")

    def click(self, text):
        self.page.get_by_text(text, exact=True).click()

    def test_local_and_switch(self):
        self.click("Spotify Free")
        self.click("Start")
        self.assertEqual(self.page.evaluate("s.mode"), "local")
        self.page.evaluate("receive({settings:s, ready:true})")
        self.click("Settings")
        self.assertNotIn("Client ID", self.page.locator("body").inner_text())
        self.page.fill("#before", "2")
        self.click("Switch to Premium")
        self.assertEqual(self.page.evaluate("[s.mode,s.city,s.before]"), ["connected", "Cairo", "2"])
        self.page.evaluate("receive({settings:s, ready:false})")
        self.click("I have my Client ID")
        self.assertTrue(self.page.locator("#client").is_visible())

    def countdown(self, zone, start, target, expected, when):
        self.page.evaluate("""([zone,start,target]) => {
            Date.now=()=>Date.parse(start);
            receive({settings:{...s,mode:'local',enabled:true,zone},ready:true});
            receive({times:[['Fajr',Date.parse(target)/1000]]});
        }""", [zone, start, target])
        self.assertEqual(self.page.inner_text("#clock"), "in " + expected)
        self.assertTrue(self.page.inner_text("#time").startswith(when))

    def test_second_precision(self):
        self.countdown("Africa/Cairo", "2026-12-29T09:39:29+02:00",
                       "2026-12-29T12:00:00+02:00", "2:20:31", "Today")

    def test_next_day(self):
        self.countdown("UTC", "2026-12-29T18:30:00Z",
                       "2026-12-30T05:13:00Z", "10:43:00", "Tomorrow")

    def test_clock_change(self):
        self.countdown("America/New_York", "2026-03-08T01:30:00-05:00",
                       "2026-03-08T03:30:00-04:00", "1:00:00", "Today")
