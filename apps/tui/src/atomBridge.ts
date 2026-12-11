import type { Atom, AtomRegistry } from "effect/reactivity";

/**
 * What React's useAtomValue does for the other clients, for an immediate-mode view: an atom read
 * during a frame stays subscribed while frames keep reading it, and is released after the first
 * frame that does not, so the registry can drop its stream (and the server subscription behind it).
 */
export function createAtomView(registry: AtomRegistry.AtomRegistry, redraw: () => void) {
  const live = new Map<Atom.Atom<unknown>, () => void>();
  let read = new Set<Atom.Atom<unknown>>();

  return {
    get<A>(atom: Atom.Atom<A>): A {
      read.add(atom);
      if (!live.has(atom)) live.set(atom, registry.subscribe(atom, redraw));
      return registry.get(atom);
    },
    /** Call once after each frame is drawn. */
    endFrame() {
      for (const [atom, release] of live) {
        if (!read.has(atom)) {
          release();
          live.delete(atom);
        }
      }
      read = new Set();
    },
    get liveCount() {
      return live.size;
    },
    dispose() {
      for (const release of live.values()) release();
      live.clear();
    },
  };
}

export type AtomView = ReturnType<typeof createAtomView>;
