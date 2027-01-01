"""Test that all pages load and navigation works."""
import pytest


PAGES = [
    ("/", "index"),
    ("/play/", "play"),
    ("/nesis/", "nesis"),
    ("/lasse-engine/", "lasse-engine"),
    ("/subscribe/", "subscribe"),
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
    ("/devlog/", "/"),
    ("/devlog/from-zero-to-steam/", "/"),
    ("/self-hosting-with-claude/", "/"),
    ("/artwork/", "https://chroniclesofnesis.com/"),
    ("/music/", "https://chroniclesofnesis.com/"),
    ("/fonts/", "https://chroniclesofnesis.com/"),
])
def test_old_addresses_lead_on(page, base_url, old, new):
    """Pages that came off the site lead to the page that took their place."""
    page.goto(f"{base_url}{old}", wait_until="domcontentloaded")
    page.wait_for_url(new if new.startswith("https:") else f"{base_url}{new}")
