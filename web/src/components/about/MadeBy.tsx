import { useEffect, useState } from 'react';
import './MadeBy.css';

export const SITE_URL = 'https://anothervivek.com';
export const FEEDBACK_EMAIL = 'hello@anothervivek.com';

let versionPromise: Promise<string> | null = null;
/** The app version (package.json), from the server. */
export function appVersion(): Promise<string> {
  versionPromise ??= fetch('/api/app-info').then((r) => r.json()).then((j) => String(j.version || '')).catch(() => '');
  return versionPromise;
}

export function useAppVersion() {
  const [v, setV] = useState('');
  useEffect(() => { appVersion().then(setV); }, []);
  return v;
}

export const feedbackHref = (version: string) =>
  `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(`Quick Video Editor ${version} feedback`)}`;

/** "Made with ❤️ by @anothervivek" + the feedback address. Links open in the browser / mail app. */
export function MadeBy({ compact = false }: { compact?: boolean }) {
  const version = useAppVersion();
  return (
    <div className={'made-by' + (compact ? ' compact' : '')}>
      <span>Made with <span className="heart" aria-label="love">❤️</span> by <a href={SITE_URL} target="_blank" rel="noreferrer">@anothervivek</a></span>
      <span className="made-sep">·</span>
      <span>Feedback and anything else: <a href={feedbackHref(version)} target="_blank" rel="noreferrer">{FEEDBACK_EMAIL}</a></span>
    </div>
  );
}
