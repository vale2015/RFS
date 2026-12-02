"use client";
import { useEffect, useRef } from "react";

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

function focusable(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((node) => !node.disabled && node.type !== "hidden" && node.getAttribute("aria-hidden") !== "true");
}

/**
 * Keyboard behaviour for a modal dialog: Escape closes it, Tab and Shift+Tab stay inside it, focus moves into the
 * dialog when it opens (to `initialFocusRef` when given, otherwise the first control) and returns to the element
 * that opened it when it closes. Attach the returned ref to the element with role="dialog" or "alertdialog".
 * `nested` (#87) is for a dialog opened over another: it listens in the capture phase and stops the key from reaching
 * the dialog beneath, so Escape and Tab act only on the top dialog.
 * `onEscape` may ignore the key (for example while a save is running).
 */
export default function useModalDialog(onEscape, { initialFocusRef = null, nested = false } = {}) {
  const dialogRef = useRef(null);
  const escapeRef = useRef(onEscape);
  useEffect(() => { escapeRef.current = onEscape; });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.hasAttribute("tabindex")) dialog.setAttribute("tabindex", "-1");
    (initialFocusRef?.current || focusable(dialog)[0] || dialog).focus();

    function onKeyDown(event) {
      if (nested && (event.key === "Escape" || event.key === "Tab")) event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); escapeRef.current?.(); return; }
      if (event.key !== "Tab") return;
      const items = focusable(dialog);
      if (!items.length) { event.preventDefault(); dialog.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active) || (active === dialog && event.shiftKey)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown, nested);
    return () => {
      document.removeEventListener("keydown", onKeyDown, nested);
      if (trigger?.isConnected) trigger.focus();
    };
  }, [initialFocusRef, nested]);

  return dialogRef;
}
