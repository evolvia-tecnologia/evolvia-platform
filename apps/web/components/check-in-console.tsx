'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, getToken } from '../lib/api';
import styles from './check-in-console.module.css';

type TicketResult = { kind: 'TICKET'; protocol: string; checkedInAt: string; alreadyCheckedIn: boolean };
type StaffResult = { kind: 'STAFF'; displayName: string; duty: string; checkedInAt: string; repeated: boolean };
type Result = TicketResult | StaffResult;
type Detector = { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> };
type DetectorConstructor = new (options: { formats: string[] }) => Detector;

function formatWhen(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('pt-BR');
}

export default function CheckInConsole({ eventId, embedded = false }: { eventId: string; embedded?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const scanningRef = useRef(false);
  const startingCameraRef = useRef(false);
  const mountedRef = useRef(true);
  const requestVersionRef = useRef(0);
  const [trackedEventId, setTrackedEventId] = useState(eventId);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');

  function stopCamera() {
    scanningRef.current = false;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
  }

  if (trackedEventId !== eventId) {
    setTrackedEventId(eventId);
    setCode('');
    setBusy(false);
    setResult(null);
    setError('');
    setCameraError('');
    setCameraOn(false);
  }

  useEffect(() => {
    mountedRef.current = true;
    pendingRef.current = false;
    return () => {
      mountedRef.current = false;
      requestVersionRef.current += 1;
      scanningRef.current = false;
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [eventId]);
  useEffect(() => { if (!busy && !cameraOn) inputRef.current?.focus(); }, [eventId, busy, cameraOn]);

  async function register(value: string) {
    const normalized = value.trim();
    if (!eventId || !normalized || pendingRef.current) return;
    if (!getToken()) { window.location.assign('/login'); return; }
    pendingRef.current = true;
    const requestVersion = ++requestVersionRef.current;
    setBusy(true); setError(''); setResult(null);
    try {
      const response = await api<Result>(`/events/${encodeURIComponent(eventId)}/check-in`, {
        method: 'POST', body: JSON.stringify({ code: normalized }),
      });
      if (requestVersion !== requestVersionRef.current) return;
      setResult(response); setCode('');
    } catch (caught) {
      if (requestVersion !== requestVersionRef.current) return;
      setError(caught instanceof Error ? caught.message : 'Não foi possível registrar a entrada.');
    } finally {
      if (requestVersion === requestVersionRef.current) {
        pendingRef.current = false;
        setBusy(false);
        if (!scanningRef.current) inputRef.current?.focus();
      }
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await register(code);
  }

  function clearCode() {
    setCode('');
    setError('');
    inputRef.current?.focus();
  }

  async function startCamera() {
    if (startingCameraRef.current || streamRef.current || busy) return;
    startingCameraRef.current = true;
    setCameraError('');
    const CameraDetector = (window as Window & { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
    if (!CameraDetector || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Leitura pela câmera indisponível neste navegador. Use o leitor óptico ou digite o código.');
      startingCameraRef.current = false;
      return;
    }
    try {
      const detector = new CameraDetector({ formats: ['qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' } },
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setCameraOn(true);
      const video = videoRef.current;
      if (!video || streamRef.current !== stream) {
        stream.getTracks().forEach((track) => track.stop());
        if (streamRef.current === stream) stopCamera();
        return;
      }
      const activeVideo: HTMLVideoElement = video;
      activeVideo.srcObject = stream;
      void activeVideo.play().then(() => {
        if (streamRef.current !== stream) return;
        scanningRef.current = true;
        let lastScan = 0;
        async function scan() {
          if (!scanningRef.current) return;
          try {
            const now = performance.now();
            if (activeVideo.readyState >= 2 && now - lastScan >= 250) {
              lastScan = now;
              const matches = await detector.detect(activeVideo);
              if (!scanningRef.current) return;
              const scanned = matches.find((match) => match.rawValue.trim())?.rawValue;
              if (scanned) {
                stopCamera();
                void register(scanned);
                return;
              }
            }
          } catch {
            if (!scanningRef.current) return;
            stopCamera();
            setCameraError('A leitura da câmera foi interrompida. Use o código manual ou tente novamente.');
            return;
          }
          if (scanningRef.current) frameRef.current = requestAnimationFrame(() => { void scan(); });
        }
        void scan();
      }).catch(() => {
        if (streamRef.current !== stream) return;
        stopCamera();
        setCameraError('Não foi possível iniciar a câmera. Use o código manual.');
      });
    } catch {
      if (!mountedRef.current) return;
      stopCamera();
      setCameraError('Câmera indisponível ou permissão negada. Use o leitor óptico ou digite o código.');
    } finally {
      startingCameraRef.current = false;
    }
  }

  const repeated = result?.kind === 'STAFF' ? result.repeated : result?.alreadyCheckedIn ?? false;

  return <main className={styles.page}>
    {!embedded && <header className={styles.header}>
      <p className={styles.eyebrow}>OPERAÇÃO DO EVENTO</p>
      <h1>Credenciamento e check-in</h1>
      <p>Use esta tela na entrada. O leitor óptico lê o QR Code ou o código de barras da etiqueta.</p>
    </header>}

    <div className={styles.layout}>
      <form className={styles.desk} onSubmit={submit}>
        <label htmlFor="credential-code">Código da credencial
          <input
            id="credential-code"
            ref={inputRef}
            autoComplete="off"
            spellCheck={false}
            required
            disabled={busy}
            aria-invalid={error ? true : undefined}
            aria-describedby="credential-code-help"
            placeholder="QR Code ou código de barras"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <p id="credential-code-help">O leitor pode preencher o campo e enviar Enter. O campo volta ao foco depois de cada pessoa.</p>
        <div className={styles.actions}>
          <button type="submit" disabled={busy || !eventId}>{busy ? 'Registrando…' : 'Registrar entrada'}</button>
          <button type="button" className={styles.secondary} onClick={clearCode} disabled={busy || !code}>Limpar</button>
        </div>
        <div className={styles.camera}>
          <h2 className={styles.cameraTitle}>Câmera do dispositivo</h2>
          <p>Aponte para o QR. A câmera só liga quando solicitada e para após a leitura.</p>
          <video
            ref={videoRef}
            className={styles.video}
            style={{ display: cameraOn ? 'block' : 'none' }}
            muted
            playsInline
            aria-label="Imagem ao vivo da câmera para leitura do QR"
          />
          <button
            type="button"
            className={styles.secondary}
            disabled={busy || !eventId}
            onClick={cameraOn ? stopCamera : () => { void startCamera(); }}
          >
            {cameraOn ? 'Desligar câmera' : 'Ler QR pela câmera'}
          </button>
          {cameraError && <p className={styles.error} role="alert">{cameraError}</p>}
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {result && <section className={styles.result} data-state={repeated ? 'repeat' : 'ok'} role="status" aria-live="polite">
          <strong>{result.kind === 'STAFF' ? (repeated ? 'Nova passagem da equipe registrada' : 'Entrada da equipe registrada') : repeated ? 'Entrada já registrada' : 'Entrada registrada'}</strong>
          <dl>
            {result.kind === 'STAFF' ? <><div><dt>Equipe</dt><dd>{result.displayName}</dd></div><div><dt>Função</dt><dd>{result.duty}</dd></div></> : <div><dt>Protocolo da inscrição</dt><dd>{result.protocol}</dd></div>}
            <div><dt>Horário da entrada</dt><dd><time dateTime={result.checkedInAt}>{formatWhen(result.checkedInAt)}</time></dd></div>
          </dl>
          <p>{result.kind === 'STAFF' ? 'A credencial ativa da equipe permite novas passagens.' : repeated ? 'Esta pessoa já entrou. Confira o horário antes de liberar de novo.' : 'Entrada confirmada. O campo está pronto para a próxima pessoa.'}</p>
        </section>}
      </form>

      <aside className={styles.guidance} aria-label="Como registrar a entrada">
        <p className={styles.notice}>O protocolo da inscrição não registra a entrada. Apenas inscrições confirmadas deste evento publicado podem entrar. A equipe usa credencial própria e pode entrar mais de uma vez.</p>
        <ol>
          <li>Aponte o leitor óptico para o QR Code ou para o código de barras da etiqueta.</li>
          <li>Se preferir, use a câmera do dispositivo para ler o QR.</li>
          <li>Confirme a entrada. O protocolo da inscrição, sozinho, não serve.</li>
          <li>Siga para a próxima pessoa. Quem não tiver a etiqueta pode ser encontrado na busca do posto.</li>
        </ol>
        {eventId && <Link href={`/eventos/${eventId}/painel/inscricoes`}>Consultar inscrições recebidas</Link>}
        {eventId && <Link href={`/eventos/${eventId}/painel/show`}>Ver relatórios de ingressos, acessos e catracas</Link>}
      </aside>
    </div>
  </main>;
}
