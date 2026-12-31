// DOM rectangles are in viewport pixels. CSS lengths inside the zoomed document are not.
export function placeMenu(menu: HTMLElement, point: { x: number; y: number } | HTMLElement) {
  const zoom = Number(document.documentElement.style.zoom) || 1;
  const edge = 8;
  const width = innerWidth / zoom;
  const height = innerHeight / zoom;
  menu.style.maxWidth = Math.max(0, width - 2 * edge) + "px";
  menu.style.maxHeight = Math.max(0, height - 2 * edge) + "px";
  let x: number, y: number;
  if (point instanceof HTMLElement) {
    const anchor = point.getBoundingClientRect();
    x = anchor.right / zoom - menu.offsetWidth;
    y = anchor.bottom / zoom + 5;
    if (height - y < 140 && anchor.top / zoom > height - y) {
      y = Math.max(edge, anchor.top / zoom - 5 - menu.offsetHeight);
    }
    menu.style.maxHeight = Math.max(0, height - y - edge) + "px";
  } else {
    x = point.x / zoom;
    y = point.y / zoom;
  }
  menu.style.left = Math.max(edge, Math.min(x, width - menu.offsetWidth - edge)) + "px";
  menu.style.top = Math.max(edge, Math.min(y, height - menu.offsetHeight - edge)) + "px";
}

export function watchToolbarMenus() {
  const update = () => {
    document.querySelectorAll<HTMLDetailsElement>(".project:not([hidden]) .repo-bar details[open]").forEach((details) => {
      const menu = details.querySelector<HTMLElement>(":scope > div");
      if (menu) placeMenu(menu, details);
    });
  };
  document.addEventListener("toggle", update, true);
  window.addEventListener("resize", update);
  return () => {
    document.removeEventListener("toggle", update, true);
    window.removeEventListener("resize", update);
  };
}
