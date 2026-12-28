'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import PublicDiscoveryStrip from '../components/public-discovery-strip';
import PublicEventsPreview from '../components/public-events-preview';
import PublicPlatformGuide from '../components/public-platform-guide';
import PublicSiteHeader from '../components/public-site-header';
import PublicProfilePicker from '../components/public-profile-picker';
import PublicSiteFooter from '../components/public-site-footer';
import { findEventProfileGroup } from '../lib/event-profile-catalog';
import styles from './home-viewport.module.css';

const WIZARD_PRESTART_KEY = 'evolvia_wizard_prestart_v2';

function readPersistedEventType(): string {
  try {
    const raw = localStorage.getItem(WIZARD_PRESTART_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { eventType?: unknown };
    return findEventProfileGroup(parsed.eventType) ? parsed.eventType as string : '';
  } catch {
    return '';
  }
}

function persistEventType(eventType: string) {
  try {
    const raw = localStorage.getItem(WIZARD_PRESTART_KEY);
    const previous = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    localStorage.setItem(WIZARD_PRESTART_KEY, JSON.stringify({ ...previous, eventType }));
  } catch {
    try {
      localStorage.setItem(WIZARD_PRESTART_KEY, JSON.stringify({ eventType }));
    } catch {
      // Storage may be disabled; selection remains available in React state.
    }
  }
}

export default function HomePage() {
  const [selectedEventType, setSelectedEventType] = useState('');

  useEffect(() => {
    setSelectedEventType(readPersistedEventType());
  }, []);

  function chooseEventType(eventType: string) {
    setSelectedEventType(eventType);
    persistEventType(eventType);
  }

  return <>
    <a className="skip-link" href="#main-content">Pular para o conteúdo principal</a>
    <div className={`shell ${styles.viewport}`}>
    <PublicSiteHeader current="home" />
    <main id="main-content" tabIndex={-1}>
    <PublicDiscoveryStrip />

    <section className="container hero" aria-labelledby="home-hero-title">
      <div>
        <h2 id="home-hero-title">Seu evento começa com uma conversa.</h2>
        <p>A EVA faz perguntas simples, sugere as melhores configurações e ajuda você a construir seu evento sem depender de uma equipe técnica.</p>
        <div className={`nav-actions ${styles.primaryActions}`}>
          <Link className="btn btn-primary" href="/cadastro">Começar meu evento</Link>
          <Link className="btn btn-secondary" href="/eventos">Explorar eventos</Link>
        </div>
      </div>

      <div className="hero-card">
        <div className="eva-bubble" id="event-type-question">
          Olá! Eu sou a EVA. Para começarmos, qual é o perfil do seu evento?
        </div>

        <PublicProfilePicker selectedEventType={selectedEventType} onChoose={chooseEventType} />
      </div>
    </section>

      <PublicEventsPreview />
      <PublicPlatformGuide />
    </main>
    </div>
    <PublicSiteFooter />
  </>;
}
