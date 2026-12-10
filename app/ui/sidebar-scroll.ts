import { SIDEBAR_MOTION_END } from "./sidebar-motion";

/** Keep the narrow rail's fixed submenus anchored to the scrolled nav.
 * Native wheel scrolling is preserved inside the nav; at its edges and on
 * the pinned logo/footer, wheel input must never scroll the main document.
 */
export function bindSidebarScroll(sidebar: HTMLElement): () => void {
  const nav = sidebar.querySelector<HTMLElement>(".home-workspaces-primary");
  if (!nav) return () => {};
  const desktop = window.matchMedia("(min-width: 801px)");
  const shell = sidebar.closest<HTMLElement>(".home-shell");
  const collapsed = () => desktop.matches && Boolean(shell?.classList.contains("home-shell--sidebar-collapsed"));
  function positionFlyouts() {
    if (!collapsed() || !nav || shell?.dataset.sidebarMoving === "true") return;
    const bounds = nav.getBoundingClientRect();
    for (const group of nav.querySelectorAll<HTMLElement>(".home-ved-nav-group:is(:hover, :focus-within)")) {
      const flyout = group.querySelector<HTMLElement>(".home-ved-subnav");
      if (!flyout || !flyout.offsetHeight) continue;
      const anchor = group.getBoundingClientRect();
      const visible = anchor.bottom > bounds.top && anchor.top < bounds.bottom;
      const minTop = Math.max(8, bounds.top);
      const maxTop = Math.max(minTop, window.innerHeight - flyout.offsetHeight - 8);
      group.style.setProperty("--sidebar-flyout-top", Math.round(Math.max(minTop, Math.min(anchor.top, maxTop))) + "px");
      group.style.setProperty("--sidebar-flyout-left", Math.round(anchor.right - 4) + "px");
      group.style.setProperty("--sidebar-flyout-visibility", visible ? "visible" : "hidden");
    }
  }
  function wheel(event: WheelEvent) {
    if (!desktop.matches || event.ctrlKey || !event.deltaY || !nav) return;
    const target = event.target instanceof Element ? event.target : null;
    const flyout = collapsed() && target?.closest<HTMLElement>(".home-ved-subnav");
    const footer = target?.closest<HTMLElement>(".home-workspaces-secondary");
    // A genuinely scrollable submenu/footer handles its own native wheel input.
    const scrollport = flyout || footer || nav;
    const max = Math.max(0, scrollport.scrollHeight - scrollport.clientHeight);
    if (nav.contains(target) || flyout || footer) {
      if (max <= 1 || (event.deltaY < 0 && scrollport.scrollTop <= 0) ||
          (event.deltaY > 0 && scrollport.scrollTop >= max - 1)) {
        event.preventDefault();
      }
      return;
    }
    // Pointer on fixed logo/blank space/collapse handle: scroll only the menu.
    event.preventDefault();
    const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? nav.clientHeight : 1;
    nav.scrollTop += event.deltaY * factor;
  }
  let frame = 0;
  function schedulePosition() {
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      positionFlyouts();
    });
  }
  sidebar.addEventListener("wheel", wheel, { passive: false });
  sidebar.addEventListener("pointerover", schedulePosition);
  sidebar.addEventListener("focusin", schedulePosition);
  shell?.addEventListener(SIDEBAR_MOTION_END, schedulePosition);
  nav.addEventListener("scroll", schedulePosition, { passive: true });
  window.addEventListener("resize", schedulePosition);
  return () => {
    sidebar.removeEventListener("wheel", wheel);
    sidebar.removeEventListener("pointerover", schedulePosition);
    sidebar.removeEventListener("focusin", schedulePosition);
    shell?.removeEventListener(SIDEBAR_MOTION_END, schedulePosition);
    nav.removeEventListener("scroll", schedulePosition);
    window.removeEventListener("resize", schedulePosition);
    if (frame) window.cancelAnimationFrame(frame);
  };
}
