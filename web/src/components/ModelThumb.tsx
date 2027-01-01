import { useState } from 'react';
import { api } from '../lib/api';
import { useStore } from '../lib/store';
import { makeModelThumb, modelThumbs } from '../lib/model/thumb';

/** The picture of a 3D model; asks for one to be drawn when there is none. */
export function ModelThumb({ name, className }: { name: string; className?: string }) {
  const v = useStore(modelThumbs, (s) => s[name] ?? 0);
  const [ok, setOk] = useState(false);
  return (
    <img
      key={v} className={className} src={api.thumbUrl(name) + (v ? `?v=${v}` : '')} alt="" draggable={false} style={ok ? undefined : { visibility: 'hidden' }}
      onLoad={() => setOk(true)} onError={() => { setOk(false); makeModelThumb(name); }}
    />
  );
}
