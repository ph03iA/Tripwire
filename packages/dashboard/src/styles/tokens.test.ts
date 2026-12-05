import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// PRD §9: WCAG AA. Words are written in the text and risk colors, so each needs 4.5:1 on every surface.
const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const tokens = Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6});/g)].map((m) => [m[1]!, m[2]!]));

const channel = (hex: string, at: number) => {
  const c = parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

test("every color a word is written in is at least 4.5:1 on every surface, and on a lime button the text is too", () => {
  const surfaces = ["bg", "raised", "card"];
  const words = ["text", "muted", "allow", "stepup", "block", "lime", "violet"];
  for (const name of [...surfaces, ...words, "on-lime"]) assert.ok(tokens[name], `--${name} is a hex color in tokens.css`);
  for (const surface of surfaces) {
    for (const word of words) {
      const ratio = contrast(tokens[word]!, tokens[surface]!);
      assert.ok(ratio >= 4.5, `--${word} on --${surface}: ${ratio.toFixed(2)}:1`);
    }
  }
  assert.ok(contrast(tokens["on-lime"]!, tokens.lime!) >= 4.5);
  assert.equal(contrast("#000000", "#FFFFFF").toFixed(0), "21", "the formula's own check");
});
