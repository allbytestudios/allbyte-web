"""Test that all pages load and navigation works."""
import pytest


PAGES = [
    ("/", "index"),
    ("/play/", "play"),
    ("/nesis/", "nesis"),
    ("/lasse-engine/", "lasse-engine"),
    ("/subscribe/", "subscribe"),
    ("/devlog/", "devlog"),
    ("/devlog/from-zero-to-steam/", "devlog post"),
    ("/artwork/", "artwork"),
    ("/fonts/", "fonts"),
]


@pytest.mark.parametrize("path,name", PAGES, ids=[p[1] for p in PAGES])
def test_page_loads(page, base_url, path, name):
    """Each page returns 200 and has visible content."""
    resp = page.goto(f"{base_url}{path}", wait_until="domcontentloaded")
    assert resp.status == 200, f"{name} page returned {resp.status}"
    # Every page should have some visible content
    page.wait_for_selector("body", state="visible")


def test_trailing_slash_redirect(page, base_url):
    """Pages without trailing slash should redirect to trailing slash version."""
    resp = page.goto(f"{base_url}/subscribe", wait_until="domcontentloaded")
    assert "/subscribe/" in page.url, f"Expected trailing slash redirect, got {page.url}"


def test_front_page_links_to_each_product(page, base_url):
    """The front page describes the three products and links to each one."""
    page.goto(f"{base_url}/", wait_until="domcontentloaded")
    for heading, href in [
        ("The Chronicles of Nesis", "https://chroniclesofnesis.com/"),
        ("Jacquard Academy", "https://jacquardacademy.com/"),
        ("Lasse Engine", "https://lasseengine.com/"),
    ]:
        band = page.locator("section", has=page.get_by_role("heading", name=heading))
        assert band.locator(f'.txt a[href="{href}"]').count() == 1, f"{heading} has no link to {href}"


@pytest.mark.parametrize("old,new", [
    ("/studio/", "/"),
    ("/devlog/studio/", "/devlog/?tag=studio"),
    ("/self-hosting-with-claude/", "/devlog/?tag=studio"),
    ("/music/", "/artwork/#music"),
])
def test_old_addresses_lead_on(page, base_url, old, new):
    """Pages that came off the site lead to the page that took their place."""
    page.goto(f"{base_url}{old}", wait_until="domcontentloaded")
    page.wait_for_url(new if new.startswith("https:") else f"{base_url}{new}")


def test_front_page_leads_to_the_devlog(page, base_url):
    """One link to the devlog, where every published post opens."""
    page.goto(f"{base_url}/", wait_until="domcontentloaded")
    assert page.locator('.devlog a[href="/devlog/"]').count() == 1
    page.goto(f"{base_url}/devlog/", wait_until="domcontentloaded")
    hrefs = [card.get_attribute("href") for card in page.locator(".devlog-card:not(.draft)").all()]
    assert hrefs
    for href in hrefs:
        assert page.request.get(f"{base_url}{href}").status == 200, href


def test_art_and_music_are_linked_from_the_game(page, base_url):
    page.goto(f"{base_url}/nesis/", wait_until="domcontentloaded")
    hrefs = [a.get_attribute("href") for a in page.locator("#art a").all()]
    assert [h.replace("https://allbyte.studio", "") for h in hrefs] == ["/artwork/", "/artwork/#music"]
