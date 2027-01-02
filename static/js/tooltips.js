/** Delayed 3-Second Hover Help Bubble System:
 *  - Hovering over any button or control for 3 seconds pops up a sleek frosted-glass
 *    bubble explaining what the control does, clamped cleanly inside the viewport.
 *  - Works automatically across static and dynamically rendered panels via event delegation.
 */

const HOVER_DELAY_MS = 3000;

function inferAutoHelp(el) {
  if (!el) return "";
  if (el.dataset.help) return el.dataset.help;
  if (el.dataset.origTitle) return el.dataset.origTitle;
  const nativeTitle = el.getAttribute("title");
  if (nativeTitle) return nativeTitle;
  if (el.dataset.tooltip) return el.dataset.tooltip;
  if (el.getAttribute("aria-label")) return el.getAttribute("aria-label");

  // Helpful inferred descriptions for dynamic action buttons
  if (el.dataset.hpDelta) {
    const d = Number(el.dataset.hpDelta);
    return d < 0
      ? `Deal ${Math.abs(d)} damage (absorbs Temp HP first, never goes below 0 HP).`
      : `Heal ${d} hit points immediately.`;
  }
  if (el.dataset.size) {
    return `Resize this token to ${el.dataset.size} D&D creature scale.`;
  }
  if (el.dataset.quickDie) {
    return `Roll ${el.dataset.quickDie} immediately and share the result in the table roll log.`;
  }
  if (el.dataset.upgPush) {
    return "Push this presaved upgrade to the selected player(s): overwrites filled stats and safely adds items/gold without erasing inventory.";
  }
  if (el.dataset.upgEdit) {
    return "Edit this presaved upgrade package before pushing it.";
  }
  if (el.dataset.upgDel) {
    return "Permanently delete this presaved upgrade package.";
  }
  if (el.dataset.thrRmMember) {
    return "Remove this player from the secret channel immediately.";
  }
  if (el.dataset.spawnEnemy) {
    return "Spawn this enemy onto the center of the active battle map (or drag the card directly onto any tile).";
  }
  if (el.dataset.loadRoom) {
    return "Load this saved room live onto the table with all pre-placed enemies and chests.";
  }
  return "";
}

export function initDelayedHelpTooltips() {
  const bubble = document.createElement("div");
  bubble.id = "delayed-help-bubble";
  bubble.className = "help-bubble hidden";
  bubble.setAttribute("role", "tooltip");
  document.body.appendChild(bubble);

  let activeEl = null;
  let timerId = null;

  const hide = () => {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (activeEl && activeEl.dataset.origTitle && !activeEl.getAttribute("title")) {
      activeEl.setAttribute("title", activeEl.dataset.origTitle);
      delete activeEl.dataset.origTitle;
    }
    activeEl = null;
    bubble.classList.remove("visible");
    bubble.classList.add("hidden");
  };

  const showFor = (el, text) => {
    if (!el || !document.body.contains(el) || !text) return;
    bubble.textContent = text;
    bubble.classList.remove("hidden");
    bubble.classList.remove("visible");

    // Measure after making visible off-screen
    const rect = el.getBoundingClientRect();
    const bw = bubble.offsetWidth || 220;
    const bh = bubble.offsetHeight || 40;
    const pad = 10;

    let left = rect.left + rect.width / 2 - bw / 2;
    let top = rect.top - bh - 10;
    let placedBelow = false;

    if (top < pad) {
      top = rect.bottom + 10;
      placedBelow = true;
    }
    if (left < pad) left = pad;
    if (left + bw > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - bw - pad);
    }

    bubble.style.left = `${Math.round(left)}px`;
    bubble.style.top = `${Math.round(top)}px`;
    bubble.dataset.pos = placedBelow ? "bottom" : "top";
    requestAnimationFrame(() => bubble.classList.add("visible"));
  };

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const target = e.target?.closest?.("button, [data-help], [data-tooltip], [title], input[type='range']");
    if (!target || target === activeEl) return;

    hide();
    const text = inferAutoHelp(target);
    if (!text) return;

    activeEl = target;
    // Suppress instant native OS title popup so our 3-second bubble handles it cleanly
    const nativeTitle = target.getAttribute("title");
    if (nativeTitle) {
      target.dataset.origTitle = nativeTitle;
      target.removeAttribute("title");
    }

    timerId = setTimeout(() => {
      if (activeEl === target) {
        showFor(target, text);
      }
    }, HOVER_DELAY_MS);
  });

  document.addEventListener("pointerout", (e) => {
    if (!activeEl) return;
    const related = e.relatedTarget;
    if (related && activeEl.contains(related)) return;
    if (e.target === activeEl || activeEl.contains(e.target)) {
      hide();
    }
  });

  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("scroll", hide, true);
  document.addEventListener("keydown", hide, true);
  window.addEventListener("blur", hide);
}
