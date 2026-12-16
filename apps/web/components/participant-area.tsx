'use client';

import Link from 'next/link';
import { downloadCertificatePdf } from '../lib/certificate-pdf-download';
import { useEffect, useRef, useState } from 'react';
import EvaScreenSupport from './eva-screen-support';
import styles from './participant-area.module.css';
import CredentialQr from './credential-qr';
import EventEvaluationForm from './event-evaluation-form';
import ScientificAuthorPanel from './scientific-author-panel';
import ParticipantAgenda from './participant-agenda';
import ParticipantRegistrationEditor from './participant-registration-editor';
import RegistrationRefundRequest from './registration-refund-request';
import { paymentLabel, registrationLabel, sessionDelay } from './participant-status';
import type { PaymentStatus, RegistrationStatus } from './participant-status';
import {
  publicParticipantCodeLabel,
  publicParticipantStatusLead,
  publicPaymentReceiptHeading,
  publicRegistrationNoun,
} from '../lib/public-registration-cta';

type Area = {
  event: { name: string; slug: string; profileCode: string; startDate: string | null; endDate: string | null; format: string; venue: string | null };
  registration: { protocol: string; status: RegistrationStatus; category: string; lot: string; finalPriceCents: number; confirmedAt: string | null; expiresAt: string | null };
  payment: { status: PaymentStatus; paidAt: string | null } | null;
  paymentReceipt: { number: string; amountCents: number; paidAt: string; issuedAt: string; seller: { legalName: string; taxId: string; kind: string; revision: number } } | null;
  fiscalDocument: { status: 'NOT_CONFIGURED' };
  credential: { code: string; checkedInAt: string | null } | null;
  certificate: { eligible: boolean; code: string | null; hours: number | null; issuedAt: string | null; feeCents: 0 };
  roleCertificates?: { feeCents: 0; certificates: RoleCertificate[] };
  transmission: { kind: 'VIDEOCONFERENCE' | 'LIVE' | 'RECORDED'; title: string; url: string } | null;
  sessionExpiresAt: string;
};

type RoleCertificate = {
  role: string;
  label: string;
  subjectLabel: string;
  code: string | null;
  hours: number | null;
  issuedAt: string | null;
  feeCents: 0;
};

const transmissionLabel = {
  VIDEOCONFERENCE: 'Abrir videoconferência',
  LIVE: 'Assistir ao vivo',
  RECORDED: 'Assistir à gravação',
} as const;

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
async function readJson<T>(response: Response, fallbackMessage: string): Promise<T> {
  const raw = await response.text();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(fallbackMessage);
    return parsed as T;
  } catch { throw new Error(fallbackMessage); }
}

const participantEva = [
  { question: 'Você mostra informações de outros autores?', answer: 'Não mostro parecer, nota ou o trabalho de outra pessoa.' },
  { question: 'Como funciona a agenda?', answer: 'As atividades confirmadas aparecem na agenda. A inscrição em atividade depende de vaga e não pode colidir com outra atividade ou apresentação sua.' },
{ question: 'O certificado é cobrado?', answer: 'Não. O download do certificado de participação não é cobrado.' },
{ question: 'Quando posso emitir?', answer: 'Quando a organização libera e a sua entrada neste evento já foi registrada. Sem presença, o certificado não sai.' },
{ question: 'A consulta pública mostra meu documento?', answer: 'Não. Quem tem o código vê o nome publicado, o evento, a carga horária e a data. E-mail, CPF e protocolo ficam de fora.' },
{ question: 'Quando a carta aparece?', answer: 'Depois que a comissão aceita ou recusa o seu trabalho. Trabalho em avaliação ainda não tem carta.' },
{ question: 'A carta é um certificado?', answer: 'Não. Ela confirma a decisão do trabalho. Certificado e credencial de entrada são documentos diferentes.' },
{ question: 'A carta sai da plataforma?', answer: 'Não. Ela é gerada na hora com os dados desta inscrição e pode ser lida ou baixada aqui. A EVA não envia e-mail nem parecer.' },
{ question: 'Como acesso outro evento?', answer: 'Volte a Meus eventos e escolha outra inscrição da sua conta.' },
{ question: 'O certificado aparece aqui?', answer: 'Depois de entrar, se a organização tiver liberado e a presença estiver registrada. O download não é cobrado.' },
];

export default function ParticipantArea(props: {
  slug: string;
  initialAccessToken?: string;
  initialProfileCode?: string | null;
  initialEventType?: string | null;
  onExit?: (message?: string) => void;
}) {
  return <>
    <EvaScreenSupport guide="participant" additionalQuestions={participantEva} />
    <ParticipantAreaView {...props} />
  </>;
}

function ParticipantAreaView({
  slug,
  initialAccessToken,
  initialProfileCode = null,
  initialEventType = null,
  onExit,
}: {
  slug: string;
  initialAccessToken?: string;
  initialProfileCode?: string | null;
  initialEventType?: string | null;
  onExit?: (message?: string) => void;
}) {
  const requestEpoch = useRef(0);
  const [section, setSection] = useState('overview');
  const [token, setToken] = useState<string | null>(initialAccessToken ?? null);
  const [area, setArea] = useState<Area | null>(null);
  const [eventProfile, setEventProfile] = useState<{ profileCode: string | null; eventType: string | null }>({
    profileCode: initialProfileCode,
    eventType: initialEventType,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const profileCode = area?.event.profileCode ?? eventProfile.profileCode;
  const eventType = eventProfile.eventType;
  const registrationNoun = publicRegistrationNoun(profileCode, eventType);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/public/events/${encodeURIComponent(slug)}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = await readJson<{ event?: { profileCode?: string | null; eventType?: string | null } }>(
          response,
          'Não foi possível carregar o evento.',
        );
        if (controller.signal.aborted || !payload.event) return;
        setEventProfile({
          profileCode: payload.event.profileCode ?? null,
          eventType: payload.event.eventType ?? null,
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [slug]);

  useEffect(() => {
    if (!initialAccessToken) return;
    const controller = new AbortController();
    fetch(`/api/public/events/${encodeURIComponent(slug)}/participant/me`, {
      cache: 'no-store', headers: { authorization: `Bearer ${initialAccessToken}` }, signal: controller.signal,
    }).then(async (response) => {
      if (response.status === 401) {
        if (!controller.signal.aborted) {
          const message = 'Sua sessão expirou. Entre novamente para consultar a inscrição.';
          if (onExit) onExit(message);
          else { setToken(null); setError(message); }
        }
        return;
      }
      const payload = await readJson<Area & { message?: string }>(response, 'Não foi possível carregar sua inscrição.');
      if (!response.ok) throw new Error(payload.message ?? 'Não foi possível carregar sua inscrição.');
      if (!controller.signal.aborted) setArea(payload);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'Não foi possível carregar sua inscrição.');
    });
    return () => controller.abort();
  }, [slug, initialAccessToken, onExit]);

  useEffect(() => {
    if (!area) return;
    const delay = sessionDelay(area.sessionExpiresAt, Date.now());
    if (delay === 0) {
      requestEpoch.current += 1;
      if (onExit) onExit('Sua sessão expirou. Entre novamente para consultar a inscrição.');
      else { setToken(null); setArea(null); setBusy(false); setError('Sua sessão expirou. Entre novamente para consultar a inscrição.'); }
      return;
    }
    const timer = window.setTimeout(() => {
      requestEpoch.current += 1;
      if (onExit) onExit('Sua sessão expirou. Entre novamente para consultar a inscrição.');
      else { setToken(null); setArea(null); setBusy(false); setError('Sua sessão expirou. Entre novamente para consultar a inscrição.'); }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [area, onExit]);

  async function refresh() {
    if (!token || busy) return;
    const request = ++requestEpoch.current;
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/public/events/${encodeURIComponent(slug)}/participant/me`, {
        cache: 'no-store', headers: { authorization: `Bearer ${token}` },
      });
      if (request !== requestEpoch.current) return;
      if (response.status === 401) {
        requestEpoch.current += 1;
        if (onExit) onExit('Sua sessão expirou. Entre novamente para consultar a inscrição.');
        else { setToken(null); setArea(null); setBusy(false); setError('Sua sessão expirou. Entre novamente para consultar a inscrição.'); }
        return;
      }
      const payload = await readJson<Area & { message?: string }>(response, 'Não foi possível atualizar sua inscrição.');
      if (request !== requestEpoch.current) return;
      if (!response.ok) throw new Error('Não foi possível atualizar sua inscrição.');
      if (sessionDelay(payload.sessionExpiresAt, Date.now()) === 0) {
        requestEpoch.current += 1;
        if (onExit) onExit('Sua sessão expirou. Entre novamente para consultar a inscrição.');
        else { setToken(null); setArea(null); setBusy(false); setError('Sua sessão expirou. Entre novamente para consultar a inscrição.'); }
        return;
      }
      setArea(payload);
    } catch (caught) {
      if (request === requestEpoch.current || !token) {
        setError(caught instanceof Error ? caught.message : 'Não foi possível atualizar sua inscrição.');
      }
    } finally { if (request === requestEpoch.current) setBusy(false); }
  }

  async function issueCertificate() {
    if (!token || busy) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/public/events/${encodeURIComponent(slug)}/participant/certificate`, {
        method: 'POST', headers: { authorization: `Bearer ${token}` },
      });
      const payload = await readJson<{ code?: string; hours?: number | null; issuedAt?: string; message?: string; error?: { message?: string } }>(response, 'Não foi possível emitir o certificado.');
      if (!response.ok || !payload.code || !/^[a-f0-9]{32}$/u.test(payload.code)) {
        throw new Error(payload.error?.message ?? payload.message ?? 'Não foi possível emitir o certificado.');
      }
      const issued = { eligible: true as const, code: payload.code, hours: payload.hours ?? null, issuedAt: payload.issuedAt ?? null, feeCents: 0 as const };
      setArea((current) => current ? { ...current, certificate: issued } : current);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível emitir o certificado.');
    } finally { setBusy(false); }
  }

  async function issueRoleCertificates() {
    if (!token || busy) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/public/events/${encodeURIComponent(slug)}/participant/certificate-roles`, {
        method: 'POST', headers: { authorization: `Bearer ${token}` },
      });
      const payload = await readJson<{ feeCents?: number; certificates?: RoleCertificate[]; message?: string; error?: { message?: string } }>(response, 'Não foi possível emitir os certificados.');
      if (!response.ok || payload.feeCents !== 0 || !Array.isArray(payload.certificates)) {
        throw new Error(payload.error?.message ?? payload.message ?? 'Não foi possível emitir os certificados.');
      }
      setArea((current) => current ? { ...current, roleCertificates: { feeCents: 0, certificates: payload.certificates ?? [] } } : current);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível emitir os certificados.');
    } finally { setBusy(false); }
  }

  function downloadReceipt(receipt: NonNullable<Area['paymentReceipt']>) {
    const content = [
      publicPaymentReceiptHeading(profileCode, eventType),
      'Este comprovante não é uma nota fiscal.',
      `Número: ${receipt.number}`,
      `Evento: ${area?.event.name ?? ''}`,
      `${registrationNoun === 'ingresso' ? 'Ingresso' : 'Inscrição'}: ${area?.registration.protocol ?? ''}`,
      `Organizador vendedor: ${receipt.seller.legalName}`,
      `Documento do vendedor: ${receipt.seller.taxId}`,
      `Valor pago: ${money.format(receipt.amountCents / 100)}`,
      `Pagamento confirmado em: ${new Date(receipt.paidAt).toLocaleString('pt-BR')}`,
      `Comprovante gerado em: ${new Date(receipt.issuedAt).toLocaleString('pt-BR')}`,
    ].join('\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = window.document.createElement('a');
    link.href = url;
    link.download = `comprovante-evolvia-${receipt.number}.txt`;
    window.document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  async function leave() {
    const activeToken = token;
    requestEpoch.current += 1;
    setToken(null); setArea(null); setError(''); setBusy(false);
    onExit?.();
    if (!activeToken) return;
    try {
      const response = await fetch(`/api/public/events/${encodeURIComponent(slug)}/participant/sessions/current`, {
        method: 'DELETE', headers: { authorization: `Bearer ${activeToken}` },
      });
      if (!response.ok) throw new Error('Falha ao revogar.');
    } catch {
      setError('A sessão saiu deste navegador, mas a revogação no servidor não pôde ser confirmada. Ela expira em até 15 minutos.');
    }
  }

  if (initialAccessToken && token && !area) return <main className={styles.page}>{error ? <><p role="alert">{error}</p><button type="button" onClick={refresh} disabled={busy}>Tentar novamente</button></> : <p role="status">Carregando inscrição…</p>}</main>;

  if (area) {
    const confirmed = area.registration.status === 'CONFIRMED';
    const sections = [
      { id: 'overview', label: 'Visão geral', available: true },
      { id: 'data', label: 'Meus dados', available: Boolean(token) },
      { id: 'credential', label: 'Credencial', available: Boolean(area.credential) },
      { id: 'works', label: 'Meus trabalhos', available: Boolean(token && confirmed && area.event.profileCode === 'SCIENTIFIC_EVENT') },
      { id: 'agenda', label: 'Minha agenda', available: Boolean(token && confirmed) },
      { id: 'finance', label: 'Financeiro', available: Boolean(token || area.paymentReceipt) },
      { id: 'certificates', label: 'Certificados', available: Boolean(area.certificate?.eligible || area.roleCertificates?.certificates.length) },
      { id: 'evaluation', label: 'Avaliações', available: Boolean(token && confirmed) },
      { id: 'transmission', label: 'Transmissão', available: Boolean(area.transmission) },
    ].filter(item => item.available);
    const current = sections.find(item => item.id === section) ?? sections[0];
    return <div className={styles.page}>
    <header className={styles.workspaceHeader}><strong>EVOLVIA</strong><span>Área do participante</span></header>
    <div className={styles.workspace}>
    <nav className={styles.navigation} aria-label="Navegação do participante">
      <p className={styles.eyebrow}>MEUS EVENTOS</p>
      {sections.map(item => <button key={item.id} type="button" aria-current={current.id === item.id ? 'page' : undefined} onClick={() => setSection(item.id)}>{item.label}</button>)}
    </nav>
    <div className={styles.workspaceContent}>
    <p className={styles.breadcrumb}>Meus eventos / {current.label}</p>
    <section className={styles.card} aria-labelledby="participant-title">
      <p className={styles.eyebrow}>ÁREA DO PARTICIPANTE</p>
      <h1 id="participant-title">{area.event.name}</h1>
      <p>{publicParticipantStatusLead(area.event.profileCode, eventType)}</p>
      <div hidden={current.id !== 'overview'}>
      <dl className={styles.details}>
        <div><dt>{publicParticipantCodeLabel(area.event.profileCode, eventType)}</dt><dd>{area.registration.protocol}</dd></div>
        <div><dt>{publicRegistrationNoun(area.event.profileCode, eventType) === 'ingresso' ? 'Ingresso' : 'Inscrição'}</dt><dd>{registrationLabel(area.registration.status)}</dd></div>
        <div><dt>Categoria</dt><dd>{area.registration.category}</dd></div>
        <div><dt>Lote</dt><dd>{area.registration.lot}</dd></div>
        <div><dt>Valor</dt><dd>{money.format(area.registration.finalPriceCents / 100)}</dd></div>
        <div><dt>Pagamento</dt><dd>{paymentLabel(area.payment?.status ?? null)}</dd></div>
      </dl>
      <div className={styles.quickLinks}>{sections.filter(item => item.id !== 'overview').map(item => <button key={item.id} type="button" onClick={() => setSection(item.id)}>{item.label}<small>Acessar</small></button>)}</div>
      </div>
      <div hidden={current.id !== 'finance'}>
      {area.paymentReceipt && <section aria-labelledby="payment-receipt-title">
        <h2 id="payment-receipt-title">Comprovante de pagamento</h2>
        <p>Pagamento confirmado pelo provedor. Este comprovante não é uma nota fiscal.</p>
        <dl className={styles.details}>
          <div><dt>Número</dt><dd>{area.paymentReceipt.number}</dd></div>
          <div><dt>Organizador vendedor</dt><dd>{area.paymentReceipt.seller.legalName}</dd></div>
          <div><dt>Documento do vendedor</dt><dd>{area.paymentReceipt.seller.taxId}</dd></div>
          <div><dt>Valor pago</dt><dd>{money.format(area.paymentReceipt.amountCents / 100)}</dd></div>
          <div><dt>Confirmado em</dt><dd suppressHydrationWarning>{new Date(area.paymentReceipt.paidAt).toLocaleString('pt-BR')}</dd></div>
        </dl>
        <button type="button" onClick={() => downloadReceipt(area.paymentReceipt!)}>Baixar comprovante (.txt)</button>
        <p>Nota fiscal: emissão ainda não configurada para este evento.</p>
      </section>}
      {token && <RegistrationRefundRequest slug={slug} token={token} />}
      </div>
      <div hidden={current.id !== 'transmission'}>
      {area.transmission && <section aria-labelledby="transmission-title">
        <h2 id="transmission-title">Transmissão</h2>
        <p>{area.transmission.title}</p>
        <p><a href={area.transmission.url} target="_blank" rel="noopener noreferrer">{transmissionLabel[area.transmission.kind]}</a></p>
      </section>}
      </div>
      <div hidden={current.id !== 'credential'}>
      {area.credential && <section aria-labelledby="credential-title">
        <h2 id="credential-title">Credencial de acesso</h2>
        <p>Apresente este QR à equipe de credenciamento. Ele é válido apenas para este evento.</p>
        <CredentialQr code={area.credential.code} />
        <p data-a11y-speak="off"><small>Código para leitura manual: <code style={{ overflowWrap: 'anywhere' }}>{area.credential.code}</code></small></p>
        {area.credential.checkedInAt && <p role="status">Entrada registrada em {new Date(area.credential.checkedInAt).toLocaleString('pt-BR')}.</p>}
      </section>}
      </div>
      <div hidden={current.id !== 'certificates'}>
      {area.certificate?.eligible && <section aria-labelledby="certificate-title">
        <h2 id="certificate-title">Certificado de participação</h2>
        <p>O download não é cobrado. Ele só existe porque a entrada neste evento foi registrada.</p>
        {area.certificate.code
          ? <p><a className={styles.certificateLink} href={`/certificado/${area.certificate.code}`}>Baixar certificado</a> <a className={styles.certificateLink} href={`/api/public/certificates/${area.certificate.code}/pdf`} onClick={(event) => {
            event.preventDefault();
            const code = area.certificate?.code;
            if (code) void downloadCertificatePdf(code).then((message) => { if (message) setError(message); });
          }}>Baixar PDF</a></p>
          : <button type="button" onClick={() => void issueCertificate()} disabled={busy}>Emitir certificado</button>}
      </section>}
      {area.roleCertificates && area.roleCertificates.certificates.length > 0 && <section aria-labelledby="role-certificate-title">
        <h2 id="role-certificate-title">Certificados por atividade e papel</h2>
        <p>O download não é cobrado. Cada item depende de presença na atividade ou de papel científico confirmado.</p>
        <ul>
          {area.roleCertificates.certificates.map((item, index) => <li key={item.code ?? `${item.role}:${item.subjectLabel}:pendente-${index}`}>
            {item.label}: {item.subjectLabel}
            {item.code && /^[a-f0-9]{32}$/u.test(item.code)
              ? <> — <a className={styles.certificateLink} href={`/certificado/${item.code}`}>Abrir certificado</a></>
              : ' — ainda não emitido'}
          </li>)}
        </ul>
        {area.roleCertificates.certificates.some((item) => !item.code) && <button type="button" onClick={() => void issueRoleCertificates()} disabled={busy}>Emitir certificados liberados</button>}
      </section>}
      </div>
      <div hidden={current.id !== 'data'}>{token && <ParticipantRegistrationEditor slug={slug} token={token} />}</div>
      <div hidden={current.id !== 'evaluation'}>{token && area.registration.status === 'CONFIRMED' && <EventEvaluationForm slug={slug} token={token} />}</div>
      <div hidden={current.id !== 'works'}>{token && area.event.profileCode === 'SCIENTIFIC_EVENT' && area.registration.status === 'CONFIRMED' && <ScientificAuthorPanel slug={slug} token={token} />}</div>
      <div hidden={current.id !== 'agenda'}>{token && area.registration.status === 'CONFIRMED' && <ParticipantAgenda slug={slug} token={token} embedded />}</div>
      <p className={styles.session}>Por segurança, sua sessão termina às {new Date(area.sessionExpiresAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.</p>
      {area.registration.status === 'PENDING_PAYMENT' && <p>Após concluir o pagamento, atualize a situação para conferir a confirmação.</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.actions}>
        <button type="button" onClick={refresh} disabled={busy}>{busy ? 'Atualizando…' : 'Atualizar situação'}</button>
        <button type="button" onClick={leave}>Sair com segurança</button>
      </div>
      
    </section>
    </div>
    </div>
  </div>;
  }

  return <main className={styles.page}>
    <section className={styles.card} aria-labelledby="access-title">
      <p className={styles.eyebrow}>ÁREA DO PARTICIPANTE</p>
      <h1 id="access-title">Acesse seus eventos</h1>
      <p>Entre na sua conta Evolvia com e-mail e senha e escolha o evento desejado.</p>
      <Link href="/participante">Acessar meus eventos</Link>
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </section>
  </main>;
}
