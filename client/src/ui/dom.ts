/** Tiny DOM helpers for the overlay UI. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', parent?: HTMLElement | null, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

export function show(e: HTMLElement, on: boolean, display = 'block'): void {
  const v = on ? display : 'none';
  if (e.style.display !== v) e.style.display = v;
}

/** Only touch the DOM when a value actually changes (the HUD updates every frame). */
export function setText(e: HTMLElement, s: string): void { if (e.textContent !== s) e.textContent = s; }
export function setWidth(e: HTMLElement, frac: number): void {
  const v = `${Math.max(0, Math.min(1, frac)) * 100}%`;
  if (e.style.width !== v) e.style.width = v;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
