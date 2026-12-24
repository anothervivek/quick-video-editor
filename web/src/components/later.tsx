// Panels and dialogs that load after the first paint. They are fetched one by
// one while the app is idle, so by the time one is opened it is already here
// and draws at once. (React.lazy would blank it for a frame even then.)

import { ComponentType, useEffect, useState } from 'react';

const waiting: (() => Promise<unknown>)[] = [];

export function later<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  let C: ComponentType<P> | null = null;
  let job: Promise<void> | null = null;
  const fetch = () => (job ??= load().then((c) => { C = c; }, (e) => { job = null; throw e; }));
  waiting.push(fetch);
  return function Later(props: P) {
    const [, redraw] = useState(0);
    useEffect(() => { if (!C) fetch().then(() => redraw(1), () => {}); }, []);
    return C && <C {...props} />;
  };
}

/** Fetch everything that is still waiting, one piece per idle moment. */
export function loadTheRest() {
  const next = () => {
    const fn = waiting.shift();
    if (fn) requestIdleCallback(() => { fn().catch(() => {}).then(next); }, { timeout: 1500 });
  };
  next();
}
