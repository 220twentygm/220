import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("page metadata uses the official Two Twenty brand", async () => {
  const html = await readFile(new URL("index.html", root), "utf8");

  assert.match(html, /<title>Two Twenty \| Dialed In<\/title>/);
  assert.match(html, /name="application-name" content="Two Twenty"/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Two Twenty"/);
  assert.match(html, /property="og:site_name" content="Two Twenty"/);
  assert.match(html, /property="og:title" content="Two Twenty \| Dialed In"/);
  assert.match(html, /name="twitter:title" content="Two Twenty \| Dialed In"/);
});

test("web app manifest uses Two Twenty and 220", async () => {
  const manifest = JSON.parse(await readFile(new URL("public/site.webmanifest", root), "utf8"));

  assert.equal(manifest.name, "Two Twenty");
  assert.equal(manifest.short_name, "220");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
});
