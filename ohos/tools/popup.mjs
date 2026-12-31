// Verify toolbar and context menu bounds in CSS pixels without opening any repositories.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const code = stripTypeScriptTypes(readFileSync("web/popup.ts", "utf8").replaceAll("export ", ""));
class Anchor {
  constructor(right, top) {
    this.right = right;
    this.top = top;
  }
  getBoundingClientRect() {
    return { right: this.right, top: this.top, bottom: this.top + 30 };
  }
}

for (const zoom of [0.75, 1, 1.25, 1.5, 2]) {
  const place = new Function("document", "HTMLElement", "innerWidth", "innerHeight",
    code + "\nreturn placeMenu;")({documentElement: {style: {zoom}}}, Anchor, 900, 640);
  const menu = {
    style: {},
    get offsetWidth() { return Math.min(320, parseFloat(this.style.maxWidth)); },
    get offsetHeight() { return Math.min(570, parseFloat(this.style.maxHeight)); },
  };
  for (const target of [new Anchor(36, 52), new Anchor(890, 570), {x:895, y:636}, {x:16, y:20}]) {
    place(menu, target);
    const x = parseFloat(menu.style.left), y = parseFloat(menu.style.top);
    assert(x >= 8 && y >= 8);
    assert(menu.offsetHeight > 0);
    assert(x + menu.offsetWidth <= 900 / zoom - 8);
    assert(y + menu.offsetHeight <= 640 / zoom - 8);
  }
  assert.equal(parseFloat(menu.style.left), 16 / zoom);
}
console.log("PASS: toolbar and context menus stay in bounds at five zoom levels");
