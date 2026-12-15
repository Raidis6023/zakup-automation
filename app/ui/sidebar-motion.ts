/** Coalesce measurements of expensive content while the sidebar animates.
 * Grid width still changes continuously; charts/cards/totals measure the
 * final size once, rather than triggering React renders on every frame.
 */
export const SIDEBAR_COLLAPSED_KEY = "workspace-sidebar-collapsed";
export const SIDEBAR_MOTION_END = "workspace-sidebar-motion-end";

export function beginSidebarMotion(shell: HTMLElement): () => void {
  if (!window.matchMedia("(min-width: 801px) and (prefers-reduced-motion: no-preference)").matches) return () => {};
  shell.dataset.sidebarMoving = "true";
  const token = window.getComputedStyle(shell).getPropertyValue("--ui-sidebar-motion-duration").trim();
  const parsed = Number.parseFloat(token);
  const duration = Number.isFinite(parsed) ? Math.max(0, parsed * (token.endsWith("ms") ? 1 : 1000)) : 240;
  let closed = false;
  let timeout = 0;
  function cleanup() {
    if (closed) return false;
    closed = true;
    window.clearTimeout(timeout);
    shell.removeEventListener("transitionend", onEnd);
    delete shell.dataset.sidebarMoving;
    return true;
  }
  function finish() {
    if (cleanup()) shell.dispatchEvent(new Event(SIDEBAR_MOTION_END));
  }
  function onEnd(event: TransitionEvent) {
    if (event.target === shell && event.propertyName === "grid-template-columns") finish();
  }
  shell.addEventListener("transitionend", onEnd);
  // A reversal cancels the previous transition. The caller cancels its old
  // listener before starting a new one; the fallback also handles no change,
  // resize and engines that don't emit transitionend.
  timeout = window.setTimeout(finish, duration + 160);
  return () => { cleanup(); };
}

/** A single RAF per normal resize burst, plus one final update after motion.
 * Observes all supplied targets, while preserving the original measure
 * callback (including scroll and initial measurements at the call site).
 */
export function observeWorkspaceGeometry(anchor: HTMLElement, targets: readonly HTMLElement[], measure: () => void) {
  const shell = anchor.closest<HTMLElement>(".home-shell");
  let frame = 0;
  let disposed = false;
  let previousGeometry = "";
  const moving = () => shell?.dataset.sidebarMoving === "true";
  function request() {
    if (disposed || moving() || frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (disposed || moving()) return;
      const geometry = [window.innerWidth, window.innerHeight, ...targets.flatMap(target => {
        const rect = target.getBoundingClientRect();
        return [rect.width, rect.height, target.clientWidth, target.clientHeight, target.scrollLeft, target.scrollTop, target.scrollWidth, target.scrollHeight];
      })].join(":");
      if (geometry === previousGeometry) return;
      previousGeometry = geometry;
      measure();
    });
  }
  function finishMotion() { previousGeometry = ""; request(); }
  const observer = new ResizeObserver(request);
  for (const target of targets) observer.observe(target);
  window.addEventListener("resize", request);
  shell?.addEventListener(SIDEBAR_MOTION_END, finishMotion);
  return {
    request,
    dispose() {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", request);
      shell?.removeEventListener(SIDEBAR_MOTION_END, finishMotion);
      if (frame) window.cancelAnimationFrame(frame);
    },
  };
}
