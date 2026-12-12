import Link from 'next/link';
import styles from './public-site-header.module.css';

export type PublicSiteHeaderCurrent = 'participante' | 'home' | 'login' | 'cadastro' | 'eventos' | 'evento' | 'legal' | 'ajuda';

type NavItem = {
  href: '/eventos' | '/login' | '/cadastro' | '/participante' | '/acesso' | '/ajuda' | '/acessibilidade';
  label: string;
  current?: boolean;
  primary?: boolean;
};

const NAV_BY_ROUTE: Record<PublicSiteHeaderCurrent, readonly NavItem[]> = {
  home: [
    { href: '/eventos', label: 'Eventos' },
    { href: '/ajuda', label: 'Ajuda' },
    { href: '/participante', label: 'Área do participante' },
    { href: '/login', label: 'Entrar' },
    { href: '/cadastro', label: 'Criar conta', primary: true },
  ],
  login: [
    { href: '/participante', label: 'Área do participante' },
    { href: '/eventos', label: 'Eventos' },
    { href: '/cadastro', label: 'Criar conta', primary: true },
  ],
  cadastro: [
    { href: '/participante', label: 'Área do participante' },
    { href: '/eventos', label: 'Eventos' },
    { href: '/login', label: 'Entrar' },
  ],
  eventos: [
    { href: '/ajuda', label: 'Ajuda' },
    { href: '/eventos', label: 'Eventos', current: true },
    { href: '/participante', label: 'Área do participante' },
    { href: '/login', label: 'Área do organizador' },
  ],
  evento: [
    { href: '/ajuda', label: 'Ajuda' },
    { href: '/eventos', label: 'Eventos' },
    { href: '/participante', label: 'Área do participante' },
    { href: '/login', label: 'Área do organizador' },
  ],
  ajuda: [
    { href: '/eventos', label: 'Eventos' },
    { href: '/ajuda', label: 'Ajuda', current: true },
    { href: '/acessibilidade', label: 'Acessibilidade' },
    { href: '/participante', label: 'Área do participante' },
    { href: '/login', label: 'Área do organizador' },
  ],
  participante: [
    { href: '/eventos', label: 'Eventos' },
    { href: '/participante', label: 'Área do participante', current: true },
    { href: '/login', label: 'Área do organizador' },
  ],
  legal: [
    { href: '/participante', label: 'Área do participante' },
    { href: '/eventos', label: 'Eventos' },
    { href: '/login', label: 'Entrar' },
    { href: '/cadastro', label: 'Criar conta', primary: true },
  ],
};

const SEARCHABLE: readonly PublicSiteHeaderCurrent[] = ['home', 'eventos', 'evento', 'ajuda', 'participante', 'legal'];

function uniquePageCurrent(flag: boolean, currentFlags: readonly boolean[]): 'page' | undefined {
  return flag && currentFlags.filter(Boolean).length === 1 ? 'page' : undefined;
}

export default function PublicSiteHeader({ current }: { current: PublicSiteHeaderCurrent }) {
  const showSearch = SEARCHABLE.includes(current);
  const items = NAV_BY_ROUTE[current];
  const currentFlags = items.map((item) => Boolean(item.current));

  return (
    <header className={styles.header}>
      <Link
        className={styles.brand}
        href="/"
        aria-label="Evolvia — início"
        aria-current={current === 'home' ? 'page' : undefined}
      >
        <span className={styles.brandMark} aria-hidden="true"><span /></span>
        <span className={styles.brandName} aria-hidden="true">EVOLVIA</span>
      </Link>
      {showSearch && <form className={styles.search} action="/eventos" method="get" role="search">
        <label className={styles.searchField}>
          <span>Buscar eventos</span>
          <input type="search" name="q" maxLength={120} placeholder="Nome, cidade ou tipo" />
        </label>
        <button className={styles.searchButton} type="submit">Buscar</button>
      </form>}
      <nav className={styles.nav} aria-label="Navegação principal">
        {items.map((item) => (
          <Link
            key={`${item.href}:${item.label}`}
            className={item.primary ? styles.primaryAction : styles.action}
            href={item.href}
            aria-current={uniquePageCurrent(Boolean(item.current), currentFlags)}
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
