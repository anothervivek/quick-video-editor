import { useEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, Camera, Circle, Lock, Mic, Monitor, RefreshCw, Settings2, X } from 'lucide-react';
import { useEditor } from '../../lib/editor';
import {
  Access, BubbleCorner, BubbleOptions, BubbleShape, CaptureSource, DEFAULT_BUBBLE, Permissions, PrivacyPane,
  capture, capturePermissions, captureSources, closeRecorder, listDevices, openPrivacySettings, startRecording, useCapture,
} from '../../lib/capture';
import { Segmented, Slider, fmtTime } from '../Controls';
import './Capture.css';

const SAVED = 'qve.recorder';
interface Saved { screen: boolean; camera: boolean; mic: boolean; cameraId: string; micId: string; countdown: number; fps: number; bubble: BubbleOptions }
const DEFAULTS: Saved = { screen: true, camera: false, mic: true, cameraId: '', micId: '', countdown: 3, fps: 30, bubble: DEFAULT_BUBBLE };
function loadSaved(): Saved {
  try { const s = JSON.parse(localStorage.getItem(SAVED) || '{}'); return { ...DEFAULTS, ...s, bubble: { ...DEFAULT_BUBBLE, ...s.bubble } }; } catch { return DEFAULTS; }
}

const DESKTOP = new URLSearchParams(location.search).has('desktop');
const blocked = (a: Access | undefined) => a === 'denied' || a === 'restricted';

/** The recorder: pick screen / camera / microphone, see the layout, start. */
export function RecordPanel() {
  const problem = useCapture((s) => s.problem);
  const phase = useCapture((s) => s.phase);
  const time = useEditor((s) => s.time);
  const canvas = useEditor((s) => s.project.canvas);
  const [cfg, setCfg] = useState<Saved>(loadSaved);
  const set = (patch: Partial<Saved>) => setCfg((c) => { const n = { ...c, ...patch }; localStorage.setItem(SAVED, JSON.stringify(n)); return n; });
  const [perm, setPerm] = useState<Permissions | null>(null);
  const [sources, setSources] = useState<CaptureSource[] | null>(null);
  const [sourceErr, setSourceErr] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [sourceTab, setSourceTab] = useState<'screen' | 'window'>('screen');
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const [camErr, setCamErr] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [micErr, setMicErr] = useState<string | null>(null);
  const camVideo = useRef<HTMLVideoElement>(null);

  const refreshSources = () => {
    if (!DESKTOP) return;
    setSourceErr(null);
    captureSources(400).then((list) => {
      setSources(list);
      setSourceId((id) => (id && list.some((s) => s.id === id) ? id : list.find((s) => s.kind === 'screen')?.id ?? list[0]?.id ?? null));
    }).catch((e) => { setSources([]); setSourceErr((e as Error).message); });
  };
  useEffect(() => {
    capturePermissions().then(setPerm).catch(() => setPerm(null));
    listDevices().then(({ cameras, mics }) => { setCams(cameras); setMics(mics); });
  }, []);
  useEffect(() => { if (cfg.screen && sources === null) refreshSources(); }, [cfg.screen]);

  // Live camera preview.
  useEffect(() => {
    if (!cfg.camera) { setCamStream(null); return; }
    let stream: MediaStream | null = null;
    let dead = false;
    setCamErr(null);
    navigator.mediaDevices?.getUserMedia({ video: { deviceId: cfg.cameraId ? { exact: cfg.cameraId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } } })
      .then((s) => {
        if (dead) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        setCamStream(s);
        listDevices().then(({ cameras }) => setCams(cameras));
      })
      .catch((e) => setCamErr((e as DOMException).name === 'NotAllowedError' ? 'blocked' : (e as Error).message || 'No camera found'));
    return () => { dead = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [cfg.camera, cfg.cameraId]);
  useEffect(() => { if (camVideo.current) camVideo.current.srcObject = camStream; }, [camStream]);

  // Live microphone level.
  useEffect(() => {
    if (!cfg.mic) { setLevel(0); return; }
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let dead = false;
    setMicErr(null);
    navigator.mediaDevices?.getUserMedia({ audio: { deviceId: cfg.micId ? { exact: cfg.micId } : undefined } }).then((s) => {
      if (dead) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      listDevices().then(({ mics }) => setMics(mics));
      ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      let last = 0;
      const tick = (now: number) => {
        if (now - last > 70) { last = now; an.getFloatTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v)); setLevel(Math.min(1, p * 1.4)); }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }).catch((e) => setMicErr((e as DOMException).name === 'NotAllowedError' ? 'blocked' : (e as Error).message || 'No microphone found'));
    return () => { dead = true; cancelAnimationFrame(raf); ctx?.close().catch(() => {}); stream?.getTracks().forEach((t) => t.stop()); };
  }, [cfg.mic, cfg.micId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); closeRecorder(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const screenBlocked = cfg.screen && (blocked(perm?.screen) || problem?.kind === 'screen-denied');
  const camBlocked = cfg.camera && (blocked(perm?.camera) || camErr === 'blocked' || problem?.kind === 'camera-denied');
  const micBlocked = cfg.mic && (blocked(perm?.microphone) || micErr === 'blocked' || problem?.kind === 'mic-denied');
  const nothing = !cfg.screen && !cfg.camera && !cfg.mic;
  const source = sources?.find((s) => s.id === sourceId) ?? null;
  const shown = useMemo(() => (sources ?? []).filter((s) => s.kind === sourceTab), [sources, sourceTab]);

  const start = async () => {
    // Free the previews: the recorder opens its own streams.
    setCamStream(null);
    const opts = {
      screen: cfg.screen ? { sourceId } : null,
      camera: cfg.camera ? { deviceId: cfg.cameraId || null } : null,
      mic: cfg.mic ? { deviceId: cfg.micId || null } : null,
      countdown: cfg.countdown, fps: cfg.fps, bubble: cfg.bubble,
    };
    capture.set({ panelOpen: false });
    try { await startRecording(opts); } catch { capture.set({ panelOpen: true }); }
  };

  const what = [cfg.screen && 'screen', cfg.camera && 'camera', cfg.mic && 'microphone'].filter(Boolean).join(' + ');
  const aspect = canvas.w / canvas.h;

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && closeRecorder()}>
      <div className="modal rec-panel" data-testid="record-panel">
        <header>
          <h2><Circle size={14} className="rec-title-dot" fill="currentColor" /> Record</h2>
          <button className="icon-btn" onClick={closeRecorder} title="Close (Esc)"><X size={16} /></button>
        </header>

        <div className="rec-sources">
          <SourceToggle on={cfg.screen} onChange={(screen) => set({ screen })} icon={<Monitor size={18} />} label="Screen" hint="Whole screen or a window" />
          <SourceToggle on={cfg.camera} onChange={(camera) => set({ camera })} icon={<Camera size={18} />} label="Camera" hint={cfg.screen ? 'As a bubble over the screen' : 'Full frame'} />
          <SourceToggle on={cfg.mic} onChange={(mic) => set({ mic })} icon={<Mic size={18} />} label="Microphone" hint={cfg.camera ? 'Recorded with the camera' : cfg.screen ? 'Recorded with the screen' : 'Audio only'} />
        </div>

        <div className="rec-body">
          <div className="rec-left">
            <div className="rec-stage" style={{ aspectRatio: String(cfg.screen ? (source?.thumb ? 16 / 9 : aspect) : 16 / 9) }}>
              {cfg.screen ? (
                source?.thumb ? <img src={source.thumb} alt="" draggable={false} /> : <div className="rec-stage-empty"><Monitor size={28} /><span>{DESKTOP ? 'Pick a screen or window' : 'You pick the screen or window after Start'}</span></div>
              ) : cfg.camera ? null : (
                <div className="rec-stage-empty"><Mic size={28} /><span>{cfg.mic ? 'Audio only: the take goes on an audio track' : 'Turn on a source above'}</span></div>
              )}
              {cfg.camera && (
                <div className={'rec-cam' + (cfg.screen ? ` bubble ${cfg.bubble.corner} ${cfg.bubble.shape}` : ' full')} style={cfg.screen ? { height: `${cfg.bubble.size}%` } : undefined}>
                  {camStream ? <video ref={camVideo} autoPlay muted playsInline /> : <div className="rec-cam-empty"><Camera size={20} /></div>}
                </div>
              )}
            </div>
            {cfg.mic && (
              <div className="rec-meter-row">
                <Mic size={13} className="dim" />
                <div className="rec-meter" aria-label="Microphone level"><i style={{ width: `${Math.round(Math.sqrt(level) * 100)}%` }} className={level > 0.9 ? 'hot' : ''} /></div>
                <span className="dim small">{micErr && micErr !== 'blocked' ? micErr : level > 0.02 ? 'Hearing you' : 'Say something to check the level'}</span>
              </div>
            )}

            {screenBlocked && <PermissionHelp pane="screen" what="Screen recording" detail="macOS needs your OK before any app can record the screen. Turn on Quick Video Editor in Privacy & Security › Screen & System Audio Recording, then quit and reopen the app." />}
            {camBlocked && <PermissionHelp pane="camera" what="Camera" detail="Turn on Quick Video Editor in Privacy & Security › Camera, then try again." />}
            {micBlocked && <PermissionHelp pane="microphone" what="Microphone" detail="Turn on Quick Video Editor in Privacy & Security › Microphone, then try again." />}
            {problem?.kind === 'failed' && <p className="rec-error">{problem.message}</p>}
            {cfg.screen && perm?.screen === 'not-determined' && !screenBlocked && <p className="hint inline">macOS asks for permission the first time you record the screen.</p>}
          </div>

          <div className="rec-right">
            {cfg.screen && DESKTOP && (
              <div className="field">
                <div className="row space">
                  <Segmented value={sourceTab} onChange={setSourceTab} options={[{ value: 'screen', label: 'Screens' }, { value: 'window', label: 'Windows' }]} />
                  <button className="icon-btn sm" onClick={refreshSources} title="Refresh the list"><RefreshCw size={13} /></button>
                </div>
                <div className="rec-source-grid">
                  {sources === null && <p className="hint inline">Looking for screens…</p>}
                  {sourceErr && <p className="hint inline">{sourceErr}</p>}
                  {sources && !shown.length && !sourceErr && <p className="hint inline">No {sourceTab === 'screen' ? 'screens' : 'windows'} found.</p>}
                  {shown.map((s) => (
                    <button key={s.id} className={'rec-source' + (s.id === sourceId ? ' on' : '')} onClick={() => setSourceId(s.id)} title={s.name}>
                      <span className="rec-source-thumb">{s.thumb ? <img src={s.thumb} alt="" draggable={false} /> : s.kind === 'screen' ? <Monitor size={20} /> : <AppWindow size={20} />}</span>
                      <span className="rec-source-name">{s.icon && <img src={s.icon} alt="" />}{s.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {cfg.camera && (
              <div className="field">
                <span>Camera</span>
                <select className="select" value={cfg.cameraId} onChange={(e) => set({ cameraId: e.target.value })}>
                  <option value="">Default camera</option>
                  {cams.filter((d) => d.deviceId).map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}
                </select>
                {camErr && camErr !== 'blocked' && <p className="hint inline">{camErr}</p>}
                {cfg.screen && (
                  <div className="rec-bubble">
                    <div className="rec-corners" role="group" aria-label="Bubble position">
                      {(['tl', 'tr', 'bl', 'br'] as BubbleCorner[]).map((c) => (
                        <button key={c} className={cfg.bubble.corner === c ? 'on' : ''} onClick={() => set({ bubble: { ...cfg.bubble, corner: c } })} title={`Bubble ${{ tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' }[c]}`}><i /></button>
                      ))}
                    </div>
                    <div className="rec-bubble-opts">
                      <Segmented<BubbleShape> value={cfg.bubble.shape} onChange={(shape) => set({ bubble: { ...cfg.bubble, shape } })} options={[{ value: 'circle', label: 'Circle' }, { value: 'rounded', label: 'Rounded' }, { value: 'square', label: 'Square' }]} />
                      <Slider label="Bubble size" value={cfg.bubble.size} min={12} max={60} defaultValue={DEFAULT_BUBBLE.size} onChange={(size) => set({ bubble: { ...cfg.bubble, size } })} format={(v) => `${Math.round(v)}%`} />
                    </div>
                  </div>
                )}
              </div>
            )}

            {cfg.mic && (
              <div className="field">
                <span>Microphone</span>
                <select className="select" value={cfg.micId} onChange={(e) => set({ micId: e.target.value })}>
                  <option value="">Default microphone</option>
                  {mics.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
                </select>
              </div>
            )}

            <div className="rec-opts">
              <div className="field"><span>Countdown</span>
                <Segmented value={cfg.countdown} onChange={(countdown) => set({ countdown })} options={[{ value: 0, label: 'Off' }, { value: 3, label: '3 s' }, { value: 5, label: '5 s' }, { value: 10, label: '10 s' }]} />
              </div>
              {cfg.screen && (
                <div className="field"><span>Frame rate</span>
                  <Segmented value={cfg.fps} onChange={(fps) => set({ fps })} options={[{ value: 30, label: '30' }, { value: 60, label: '60' }]} />
                </div>
              )}
            </div>
          </div>
        </div>

        <footer className="rec-foot">
          <span className="dim small">
            {nothing ? 'Turn on at least one source.' : <>Records {what}. The clips land on the timeline at <b className="num">{fmtTime(time)}</b>{cfg.screen && cfg.camera ? ', screen and camera on separate tracks' : ''}.</>}
          </span>
          <button className="btn rec-start lg" onClick={start} disabled={nothing || phase !== 'idle'} data-testid="record-start">
            <Circle size={11} fill="currentColor" /> Start recording
          </button>
        </footer>
      </div>
    </div>
  );
}

function SourceToggle({ on, onChange, icon, label, hint }: { on: boolean; onChange: (v: boolean) => void; icon: React.ReactNode; label: string; hint: string }) {
  return (
    <button className={'rec-toggle' + (on ? ' on' : '')} onClick={() => onChange(!on)} aria-pressed={on}>
      <span className="rec-toggle-ico">{icon}</span>
      <span className="rec-toggle-txt"><b>{label}</b><span>{hint}</span></span>
      <span className="rec-toggle-check" />
    </button>
  );
}

function PermissionHelp({ pane, what, detail }: { pane: PrivacyPane; what: string; detail: string }) {
  const [opened, setOpened] = useState(false);
  return (
    <div className="rec-perm" data-testid={`perm-${pane}`}>
      <Lock size={15} />
      <div>
        <b>{what} is turned off for Quick Video Editor</b>
        <p>{detail}</p>
        <div className="row">
          {DESKTOP ? (
            <button className="btn sm" onClick={() => openPrivacySettings(pane).then(() => setOpened(true)).catch(() => {})}><Settings2 size={12} /> Open System Settings</button>
          ) : <span className="dim small">Allow it in your browser's site settings.</span>}
          {opened && <span className="dim small">After switching it on, quit and reopen the app.</span>}
        </div>
      </div>
    </div>
  );
}
