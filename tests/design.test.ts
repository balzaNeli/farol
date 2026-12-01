import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Design contract, not behaviour: the CSS/HTML that carries the PlayStation + Liquid Glass system
// is easy to "clean up" into something that silently breaks the Fire TV rules. These assertions
// keep the tokens, the glass fallback, the 44px targets, the host CSP and DESIGN.md in step.

const root = new URL("../", import.meta.url);

async function read(relative: string): Promise<string> {
  return readFile(new URL(relative, root), "utf8");
}

/** Returns the body of the first `selector { ... }` rule. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `${selector} rule is missing`);
  const end = css.indexOf("}", start);
  assert.notEqual(end, -1, `${selector} rule is not closed`);
  return css.slice(start, end);
}

function pixels(body: string, property: string): number {
  const match = new RegExp(`${property}:\\s*(\\d+)px`).exec(body);
  assert.ok(match !== null, `${property} is missing from the rule`);
  return Number(match[1]);
}

test("tokens.css carries the PlayStation palette and the glass vocabulary", async () => {
  const css = await read("src/ui/tokens.css");

  assert.match(css, /--farol-color-primary:\s*#0070d1/);
  assert.match(css, /--farol-color-primary-pressed:\s*#0064b7/);
  assert.match(css, /--farol-color-canvas-parchment:\s*#f3f3f3/);
  assert.match(css, /--farol-rounded-pill:\s*9999px/);
  assert.match(css, /--farol-space-section:\s*96px/);
  assert.match(css, /--farol-glass-blur:\s*18px/);
  assert.match(css, /--farol-glass-dark-bg:/);
  assert.match(css, /--farol-glass-light-bg:/);

  // Nothing may be fetched at runtime: the CSP and the LAN-only rule both depend on it.
  assert.doesNotMatch(css, /@import\s+url\(/i);
  assert.doesNotMatch(css, /fonts\.(?:googleapis|gstatic)/i);
  assert.doesNotMatch(css, /https?:\/\//i);
});

test("glass.css keeps the blur opt-in with the opaque fallbacks", async () => {
  const css = await read("src/ui/glass.css");

  assert.match(rule(css, ".glass--blur"), /backdrop-filter:\s*blur\(var\(--farol-glass-blur\)\)/);
  assert.match(
    css,
    /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/,
  );
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)/);
  assert.match(css, /background:\s*var\(--farol-glass-dark-bg-strong\)/);
});

test("viewer targets stay at 44px or more and the D-pad focus ring stays loud", async () => {
  const css = await read("src/viewer/viewer.css");

  const targets = [".pin-key", ".pin-connect", ".watch-control", ".glass-button"];
  for (const selector of targets) {
    const body = rule(css, selector);
    assert.ok(pixels(body, "min-height") >= 44, `${selector} min-height must be >= 44px`);
  }
  assert.ok(pixels(rule(css, ".pin-key"), "min-width") >= 44);

  assert.match(css, /button:focus-visible\s*\{[^}]*outline:\s*4px solid/);
  assert.match(css, /box-shadow:\s*0 0 0 9px rgba\(0, 0, 0, 0\.75\)/);

  // The viewer must never pull a byte from the network.
  assert.doesNotMatch(css, /url\(\s*['"]?https?:/i);
  assert.doesNotMatch(css, /@import\s+url\(/i);
});

test("the host page keeps its strict CSP and loads no inline styles", async () => {
  const html = await read("src/renderer/index.html");

  assert.match(html, /style-src 'self';/);
  assert.doesNotMatch(html, /style-src[^;]*'unsafe-inline'/);
  assert.doesNotMatch(html, /<style/i);

  const viewer = await read("src/viewer/index.html");
  assert.doesNotMatch(viewer, /<style/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.doesNotMatch(viewer, /https?:\/\//i);
});

test("the host window hides the scrollbar without disabling scrolling", async () => {
  const css = await read("src/renderer/host.css");

  assert.match(css, /scrollbar-width:\s*none/);
  assert.match(css, /::-webkit-scrollbar\s*\{[^}]*display:\s*none/);
  // Hiding the gutter must not clip the layout: nothing sets overflow:hidden on the page.
  assert.doesNotMatch(css, /(?:^|\n)html\s*\{[^}]*overflow:\s*hidden/);
});

test("DESIGN.md documents the glass components it ships", async () => {
  const doc = await read("DESIGN.md");

  assert.match(doc, /## Liquid Glass Layer \(Farol extension\)/);
  for (const component of [
    "button-glass-dark:",
    "button-glass-light:",
    "glass-panel:",
    "glass-control-bar:",
    "glass-key:",
  ]) {
    assert.ok(doc.includes(component), `DESIGN.md is missing ${component}`);
  }
  assert.match(doc, /backdrop-filter: blur\(18px\) saturate\(140%\)/);
});

test("transport errors are reported, never swallowed silently", async () => {
  const main = await read("src/main/main.ts");
  const ws = await read("src/server/ws.ts");
  // Um handler `() => undefined` deixa o diagnóstico de rede na LAN sem pista alguma.
  const silent = /on\("error",\s*\(\)\s*=>\s*undefined\)/;

  assert.doesNotMatch(main, silent, "src/main/main.ts deve registrar o erro do host socket");
  assert.doesNotMatch(ws, silent, "src/server/ws.ts deve registrar o erro de transporte");
});
