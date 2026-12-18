"use client";

import { useEffect, type RefObject } from "react";

const ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], input[role="switch"], [data-menu-back]';

/**
 * Keyboard use for a popup menu, as in native menus: when it opens (or a
 * submenu replaces its items) the first item takes focus; ↑/↓ move
 * between items, wrapping; Home/End jump to the ends; → opens an item's
 * submenu; ← goes back from a submenu. Escape is handled by each menu.
 * `panel` is whatever names the current submenu, so focus moves with it.
 */
export function useMenuKeys(menuRef: RefObject<HTMLElement>, open: boolean, panel: string, onBack?: () => void) {
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;
    const items = () => [...menu.querySelectorAll<HTMLElement>(ITEMS)].filter((el) => !(el as HTMLButtonElement).disabled);
    // The first item, unless something in the menu (a search box) already has focus.
    if (!menu.contains(document.activeElement)) {
      const first = items().find((el) => !el.hasAttribute("data-menu-back")) ?? items()[0];
      first?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      const list = items();
      if (!list.length) return;
      const at = list.indexOf(document.activeElement as HTMLElement);
      const inText = (document.activeElement as HTMLElement)?.tagName === "INPUT" &&
        (document.activeElement as HTMLInputElement).type === "text";
      let next: number | null = null;
      if (e.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % list.length;
      else if (e.key === "ArrowUp") next = at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length;
      else if (e.key === "Home" && !inText) next = 0;
      else if (e.key === "End" && !inText) next = list.length - 1;
      else if (e.key === "ArrowRight" && !inText && at >= 0 && list[at].getAttribute("aria-haspopup") === "menu") {
        e.preventDefault();
        list[at].click();
        return;
      } else if (e.key === "ArrowLeft" && !inText && onBack) {
        e.preventDefault();
        onBack();
        return;
      }
      if (next === null) return;
      e.preventDefault();
      list[next].focus();
    };
    menu.addEventListener("keydown", onKey);
    return () => menu.removeEventListener("keydown", onKey);
  }, [menuRef, open, panel, onBack]);
}
