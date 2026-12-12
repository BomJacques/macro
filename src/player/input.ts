// Shared keyboard + mouse input with pointer lock. One instance, read by whichever controller is active.
export class Input {
  keys = new Set<string>();
  pressed = new Set<string>();     // keys that went down since the last frame
  dx = 0; dy = 0;                  // accumulated mouse movement since last frame
  locked = false;
  constructor(private dom: HTMLElement) {
    addEventListener('keydown', e => { if (!this.keys.has(e.code)) this.pressed.add(e.code); this.keys.add(e.code); if (e.code === 'Space') e.preventDefault(); });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    dom.addEventListener('click', () => { try { (dom.requestPointerLock as any)?.call(dom)?.catch?.(() => {}); } catch { /* embedded panes may refuse */ } });
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === dom; });
    addEventListener('mousemove', e => { if (!this.locked) return; this.dx += e.movementX; this.dy += e.movementY; });
    // mouse buttons count only once the pointer is locked (the first click just captures the mouse)
    addEventListener('mousedown', e => { if (!this.locked) return; const c = 'Mouse' + e.button; if (!this.keys.has(c)) this.pressed.add(c); this.keys.add(c); });
    addEventListener('mouseup', e => this.keys.delete('Mouse' + e.button));
  }
  down(code: string) { return this.keys.has(code); }
  hit(code: string) { return this.pressed.has(code); }
  /** Call once per frame after all controllers have read input. */
  endFrame() { this.pressed.clear(); this.dx = 0; this.dy = 0; }
}
