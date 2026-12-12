import type { Metadata } from 'next';
import Link from 'next/link';
import PublicSiteHeader from '../../components/public-site-header';
import { PUBLIC_HELP_ARTICLES } from '../../lib/public-help';
import styles from '../../components/public-help-article.module.css';

export const metadata: Metadata = {
  title: 'Ajuda',
  description: 'Inscrições, programação, credenciamento, trabalhos científicos, evento online e acessibilidade na Evolvia.',
};

export default function HelpIndexPage() {
  return <>
    <a className="skip-link" href="#main-content">Pular para o conteúdo principal</a>
    <PublicSiteHeader current="ajuda" />
    <main id="main-content" className={styles.page} tabIndex={-1}>
      <article className={styles.article}>
        <p className={styles.eyebrow}>AJUDA DA EVOLVIA</p>
        <h1>Como usar a plataforma</h1>
        <p className={styles.lead}>Explicações curtas sobre o que o participante e o organizador encontram hoje. Os planejadores locais de inscrição, trabalhos, e-posters, programação, controle de acesso, credenciamento, palestrantes, expositores, certificados e atendimento continuam disponíveis.</p>
        <ul>
          {PUBLIC_HELP_ARTICLES.map((article) => <li key={article.slug}>
            <Link href={`/ajuda/${article.slug}`}>{article.title}</Link>
            <p>{article.description}</p>
          </li>)}
          <li>
            <Link href="/ajuda/planejar-inscricao-paga">Planejar inscrição paga</Link>
            <p>Organize categorias, lotes e decisões antes de cobrar.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-trabalhos-cientificos">Planejar trabalhos científicos</Link>
            <p>Prepare critérios e papéis da comissão antes de abrir o envio.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-eposters">Planejar e-posters</Link>
            <p>Organize a sessão de e-posters antes de abrir o envio.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-programacao">Planejar programação</Link>
            <p>Organize sessões e grade antes de configurar o evento.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-controle-acesso">Planejar controle de acesso</Link>
            <p>Compare portões e fluxos conceituais antes da configuração.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-credenciamento">Planejar credenciamento</Link>
            <p>Prepare credenciais e momentos de retirada antes do evento.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-palestrantes">Planejar palestrantes</Link>
            <p>Antecipe palestrantes e conteúdos antes de configurar o evento.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-expositores">Planejar expositores</Link>
            <p>Antecipe estandes e expositores antes de configurar a feira.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-certificados">Planejar certificados</Link>
            <p>Antecipe decisões sobre certificados antes de configurar o evento.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-atendimento">Planejar atendimento</Link>
            <p>Prepare canais e momentos de suporte antes de configurar o evento.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-comunicacao">Planejar comunicação</Link>
            <p>Defina momentos e canais conceituais antes de qualquer envio.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-privacidade">Planejar privacidade</Link>
            <p>Organize finalidade, dados e retenção conceituais antes da configuração.</p>
          </li>
          <li>
            <Link href="/ajuda/planejar-materiais">Planejar materiais e kits</Link>
            <p>Compare materiais e kits conceituais antes de configurar o evento.</p>
          </li>
        </ul>
        <div className={styles.actions}>
          <Link href="/eventos">Ver eventos publicados</Link>
          <Link href="/acessibilidade">Acessibilidade</Link>
        </div>
      </article>
    </main>
  </>;
}
