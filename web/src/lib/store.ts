import { useMemo, useSyncExternalStore } from 'react';

export interface Store<T> {
  get(): T;
  set(patch: Partial<T> | ((s: T) => Partial<T>)): void;
  /** With `reads`, the listener only hears about changes to those fields (the set may grow later). */
  subscribe(listener: () => void, reads?: Set<PropertyKey>): () => void;
}

/** In a `reads` set: the listener depends on everything. */
const ALL = Symbol('all');

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Map<() => void, Set<PropertyKey> | undefined>();
  return {
    get: () => state,
    set(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p };
      const keys = Object.keys(p);
      listeners.forEach((reads, l) => { if (!reads || reads.has(ALL) || keys.some((k) => reads.has(k))) l(); });
    },
    subscribe(l, reads) {
      listeners.set(l, reads);
      return () => listeners.delete(l);
    },
  };
}

/** The live state, noting every field that is read from it. */
function recorder<T extends object>(store: Store<T>, reads: Set<PropertyKey>): T {
  return new Proxy({} as T, {
    get: (_, k) => { reads.add(k); return store.get()[k as keyof T]; },
    has: (_, k) => { reads.add(k); return k in store.get(); },
    ownKeys: () => { reads.add(ALL); return Reflect.ownKeys(store.get()); },
    getOwnPropertyDescriptor: (_, k) => { reads.add(k); return { configurable: true, enumerable: true, value: store.get()[k as keyof T] }; },
  });
}

/**
 * Subscribe to a slice. The selector must return a stable reference (a field, not a new object).
 * Only changes to fields the selector reads wake it: the playhead moves up to 120 times a second,
 * and the hundreds of components that don't show the time shouldn't run for it.
 */
export function useStore<T extends object, U>(store: Store<T>, selector: (s: T) => U): U {
  const { subscribe, state, reads } = useMemo(() => {
    const reads = new Set<PropertyKey>();
    return { subscribe: (l: () => void) => store.subscribe(l, reads), state: recorder(store, reads), reads };
  }, [store]);
  const read = () => {
    const v = selector(state);
    if ((v as unknown) !== state) return v;
    reads.add(ALL); // the whole state is wanted: depend on everything
    return store.get() as unknown as U;
  };
  return useSyncExternalStore(subscribe, read);
}
