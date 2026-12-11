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
  let activeGroup: HTMLElement | null = null;
  let suppressFocus = false;
  let pointerOwned = false;

  function groupFor(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    const group = target.closest<HTMLElement>(".home-ved-nav-group");
    return group && nav!.contains(group) ? group : null;
  }
  function parentLink(group: HTMLElement) {
    return group.querySelector<HTMLElement>(".home-ved-nav-parent > .home-workspace-link");
  }
  function isMarketplace(group: HTMLElement | null) {
    return Boolean(group && parentLink(group)?.getAttribute("data-marketplace-toggle")==="true");
  }
  function restoreDisclosure(group: HTMLElement, narrow: boolean) {
    const link=parentLink(group),flyout=group.querySelector<HTMLElement>(".home-ved-subnav");
    if(narrow&&flyout){
      link?.setAttribute("aria-expanded",activeGroup===group?"true":"false");
      link?.setAttribute("aria-controls",flyout.id);
    }else if(isMarketplace(group)&&flyout){
      link?.setAttribute("aria-expanded",link.getAttribute("data-marketplace-expanded")==="true"?"true":"false");
      link?.setAttribute("aria-controls",flyout.id);
    }else{
      link?.removeAttribute("aria-expanded");
      link?.removeAttribute("aria-controls");
    }
  }
  function setFlyout(group: HTMLElement | null, byPointer = false) {
    const next = collapsed() ? group : null;
    if (activeGroup === next) {
      if (next && byPointer) pointerOwned = true;
      return;
    }
    if (activeGroup) {
      activeGroup.removeAttribute("data-sidebar-flyout-open");
      parentLink(activeGroup)?.setAttribute("aria-expanded", "false");
      activeGroup.style.removeProperty("--sidebar-flyout-top");
      activeGroup.style.removeProperty("--sidebar-flyout-left");
      activeGroup.style.removeProperty("--sidebar-flyout-visibility");
    }
    activeGroup = next;
    pointerOwned = Boolean(next && byPointer);
    if (activeGroup) {
      activeGroup.setAttribute("data-sidebar-flyout-open", "true");
      parentLink(activeGroup)?.setAttribute("aria-expanded", "true");
      schedulePosition();
    }
  }
  function positionFlyouts() {
    if (!collapsed() || !nav || !activeGroup || shell?.dataset.sidebarMoving === "true") return;
    const group = activeGroup;
    const bounds = nav.getBoundingClientRect();
    const flyout = group.querySelector<HTMLElement>(".home-ved-subnav");
    if (!flyout || !flyout.offsetHeight) return;
    const anchor = group.getBoundingClientRect();
    if (anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) {
      setFlyout(null);
      return;
    }
    const minTop = Math.max(8, bounds.top);
    const maxTop = Math.max(minTop, window.innerHeight - flyout.offsetHeight - 8);
    group.style.setProperty("--sidebar-flyout-top", Math.round(Math.max(minTop, Math.min(anchor.top, maxTop))) + "px");
    group.style.setProperty("--sidebar-flyout-left", Math.round(anchor.right - 4) + "px");
    group.style.setProperty("--sidebar-flyout-visibility", "visible");
  }
  function onPointerOver(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const group = groupFor(event.target);
    if (group && isMarketplace(group)) {
      // Marketplace groups are click disclosures, not hover navigation.
      if (group!==activeGroup&&pointerOwned) setFlyout(null);
      return;
    }
    if (group) setFlyout(group, true);
    // Browsers can synthesize a new pointerover without a matching
    // pointerout when a fixed flyout changes layout. Listen on the
    // document, but never dismiss a keyboard-owned menu on this event.
    else if (pointerOwned) setFlyout(null);
  }
  function onPointerOut(event: PointerEvent) {
    if (event.pointerType === "touch" || !pointerOwned || !activeGroup || groupFor(event.target) !== activeGroup) return;
    const next = groupFor(event.relatedTarget);
    if (next !== activeGroup) setFlyout(isMarketplace(next)?null:next, true);
  }
  function onFocusIn(event: FocusEvent) {
    if (suppressFocus) return;
    const group=groupFor(event.target);
    if(isMarketplace(group)){
      if(group!==activeGroup)setFlyout(null);
      return;
    }
    setFlyout(group);
  }
  function onFocusOut(event: FocusEvent) {
    if (!activeGroup || groupFor(event.target) !== activeGroup) return;
    const next = groupFor(event.relatedTarget);
    if (next !== activeGroup) setFlyout(isMarketplace(next)?null:next);
  }
  function onClick(event: MouseEvent) {
    if (!collapsed() || !(event.target instanceof Element)) return;
    const group = groupFor(event.target);
    if (event.target.closest(".home-ved-subnav-link")) setFlyout(null);
    else if (isMarketplace(group)) {
      if (group&&parentLink(group)?.contains(event.target))
        setFlyout(activeGroup===group?null:group, event.detail!==0);
    } else setFlyout(group, event.detail !== 0);
  }
  function onOutsidePointer(event: PointerEvent) {
    if (event.target instanceof Element && !sidebar.contains(event.target)) setFlyout(null);
  }
  function onEscape(event: KeyboardEvent) {
    if (event.key !== "Escape" || !activeGroup) return;
    const group = activeGroup;
    event.preventDefault();
    if (document.activeElement && group.contains(document.activeElement)) {
      suppressFocus = true;
      parentLink(group)?.focus({ preventScroll: true });
      suppressFocus = false;
    }
    setFlyout(null);
  }
  // Collapsed and expanded navigation share the same links, but the
  // expanded disclosure state must remain independent of the flyout.
  let previousCollapsed: boolean | undefined;
  function syncMode() {
    const narrow = collapsed();
    if (previousCollapsed === narrow) return;
    setFlyout(null);
    previousCollapsed = narrow;
    for (const group of nav!.querySelectorAll<HTMLElement>(".home-ved-nav-group")) restoreDisclosure(group,narrow);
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
  document.addEventListener("pointerover", onPointerOver, true);
  sidebar.addEventListener("pointerout", onPointerOut);
  sidebar.addEventListener("focusin", onFocusIn);
  sidebar.addEventListener("focusout", onFocusOut);
  sidebar.addEventListener("click", onClick);
  document.addEventListener("pointerdown", onOutsidePointer, true);
  sidebar.addEventListener("keydown", onEscape);
  desktop.addEventListener("change", syncMode);
  const modeObserver = new MutationObserver(syncMode);
  if (shell) modeObserver.observe(shell, { attributes: true, attributeFilter: ["class"] });
  // React can update the wide disclosure state on deep links or selections.
  const disclosureObserver=new MutationObserver(()=>{
    for(const group of nav.querySelectorAll<HTMLElement>(".home-ved-nav-group")){
      if(isMarketplace(group))restoreDisclosure(group,collapsed());
    }
  });
  disclosureObserver.observe(nav,{subtree:true,attributes:true,attributeFilter:["data-marketplace-expanded"]});
  syncMode();
  shell?.addEventListener(SIDEBAR_MOTION_END, schedulePosition);
  nav.addEventListener("scroll", schedulePosition, { passive: true });
  window.addEventListener("resize", schedulePosition);
  return () => {
    sidebar.removeEventListener("wheel", wheel);
    document.removeEventListener("pointerover", onPointerOver, true);
    sidebar.removeEventListener("pointerout", onPointerOut);
    sidebar.removeEventListener("focusin", onFocusIn);
    sidebar.removeEventListener("focusout", onFocusOut);
    sidebar.removeEventListener("click", onClick);
    document.removeEventListener("pointerdown", onOutsidePointer, true);
    sidebar.removeEventListener("keydown", onEscape);
    desktop.removeEventListener("change", syncMode);
    modeObserver.disconnect();
    disclosureObserver.disconnect();
    setFlyout(null);
    for (const group of nav.querySelectorAll<HTMLElement>(".home-ved-nav-group")) restoreDisclosure(group,false);
    shell?.removeEventListener(SIDEBAR_MOTION_END, schedulePosition);
    nav.removeEventListener("scroll", schedulePosition);
    window.removeEventListener("resize", schedulePosition);
    if (frame) window.cancelAnimationFrame(frame);
  };
}
