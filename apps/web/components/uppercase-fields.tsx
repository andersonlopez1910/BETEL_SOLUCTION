"use client";

import { useEffect } from "react";

function uppercaseField(target: EventTarget | null) {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return false;
  if (target instanceof HTMLInputElement && target.type !== "text" && target.type !== "search") return false;
  const prototype = target instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;

  const { value, selectionStart, selectionEnd, selectionDirection } = target;
  const uppercase = value.toLocaleUpperCase("es");
  if (uppercase === value) return false;

  // Use the native setter so React still detects the edit and receives the normalized value.
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(target, uppercase);
  if (selectionStart !== null && selectionEnd !== null) {
    target.setSelectionRange(
      value.slice(0, selectionStart).toLocaleUpperCase("es").length,
      value.slice(0, selectionEnd).toLocaleUpperCase("es").length,
      selectionDirection ?? undefined,
    );
  }
  return true;
}

export function UppercaseFields() {
  useEffect(() => {
    const normalize = (event: Event) => {
      if (event instanceof InputEvent && event.isComposing) return;
      uppercaseField(event.target);
    };
    const finishComposition = (event: CompositionEvent) => {
      if (uppercaseField(event.target)) event.target?.dispatchEvent(new Event("input", { bubbles: true }));
    };

    document.addEventListener("input", normalize, true);
    document.addEventListener("change", normalize, true);
    document.addEventListener("compositionend", finishComposition, true);
    return () => {
      document.removeEventListener("input", normalize, true);
      document.removeEventListener("change", normalize, true);
      document.removeEventListener("compositionend", finishComposition, true);
    };
  }, []);

  return null;
}
