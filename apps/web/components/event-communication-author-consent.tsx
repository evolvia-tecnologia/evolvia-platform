'use client';

/**
 * Consentimento de comunicação com autores científicos (G6.8) — tela do
 * operador.
 *
 * O QUE ESTA TELA É, E O QUE ELA NÃO É
 * ------------------------------------
 * Ela REGISTRA, REVOGA e AUDITA consentimento. Ela NÃO envia nada, e o
 * despacho em lote para públicos de autores continua recusado no servidor até
 * que o substituto esteja completo e provado. O aviso no topo diz isso em
 * português, porque operador que acha que registrar consentimento dispara
 * e-mail toma decisão errada sobre o que fazer depois.
 *
 * A DECISÃO NÃO MORA AQUI
 * -----------------------
 * Quem decide se um titular está autorizado é o servidor. Esta tela mostra o
 * que ele respondeu — `permitido` e `motivo` vêm da API. Reimplementar a regra
 * no cliente criaria uma segunda verdade, e a do cliente é a que não vale.
 * O que é do cliente está em `lib/event-author-consent.ts`, é puro e tem teste
 * próprio: rótulo de recusa, combinação das listas e conversão de instante.
 *
 * DUAS COISAS QUE O OPERADOR PRECISA VER E QUASE SEMPRE FICAM ESCONDIDAS
 * ---------------------------------------------------------------------
 * 1. Quem NÃO autorizou. A tabela lista todos os autores do evento, não apenas
 *    os que têm registro — lista só de autorizados esconde justamente o que
 *    precisa de ação.
 * 2. Divergência entre a trilha e o estado vigente. A API responde
 *    `divergente`, e quando ele é verdadeiro a tela diz isso em destaque, em
 *    vez de mostrar os dois valores e deixar a conta para quem lê.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getToken } from '../lib/api';
import {
  combinarAutores,
  corpoDaConcessao,
  corpoDaRevogacao,
  dataLegivel,
  rotuloDaProcedencia,
  rotuloDoMotivo,
  type AutorDaApi,
  type ConsentimentoDaApi,
  type LinhaDaTela,
} from '../lib/event-author-consent';
import styles from './event-communication-author-consent.module.css';

const FINALIDADE = 'EVENT_BULK_AUTHORS';

type Listagem = {
  eventId: string;
  purpose: string;
  total: number;
  autorizados: number;
  consentimentos: ConsentimentoDaApi[];
  autores?: AutorDaApi[];
};

type EntradaDaTrilha = {
  kind: string;
  source: string | null;
  occurredAt: string | null;
  expiresAt: string | null;
  actorUserId: string | null;
  reason: string | null;
  registradoEm: string | null;
};

type Trilha = {
  personId: string;
  entradas: EntradaDaTrilha[];
  divergente: boolean;
  decisao: { pelaRazao: { permitido: boolean; motivo: string | null }; pelaProjecao: { permitido: boolean; motivo: string | null } };
};

export default function EventCommunicationAuthorConsent({ eventId }: { eventId: string }) {
  return <ConsentimentoDoEvento key={eventId} eventId={eventId} />;
}

function ConsentimentoDoEvento({ eventId }: { eventId: string }) {
  const [linhas, setLinhas] = useState<LinhaDaTela[]>([]);
  const [resumo, setResumo] = useState<{ total: number; autorizados: number } | null>(null);
  const [mensagem, setMensagem] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [pronto, setPronto] = useState(false);
  const [alvo, setAlvo] = useState<LinhaDaTela | null>(null);
  const [manifestadoEm, setManifestadoEm] = useState('');
  const [validade, setValidade] = useState('');
  const [motivo, setMotivo] = useState('');
  const [trilha, setTrilha] = useState<Trilha | null>(null);
  const montado = useRef(true);
  const operacao = useRef(false);
  const base = `/events/${eventId}/communication/author-consent`;

  const carregar = useCallback(async () => {
    const resposta = await api<Listagem>(base);
    if (!montado.current) return;
    setLinhas(combinarAutores(resposta.autores ?? [], resposta.consentimentos ?? []));
    setResumo({ total: resposta.total, autorizados: resposta.autorizados });
    setPronto(true);
  }, [base]);

  useEffect(() => {
    montado.current = true;
    if (!getToken()) {
      setMensagem('Entre na sua conta para ver o consentimento dos autores.');
      return () => { montado.current = false; };
    }
    carregar().catch((erro: unknown) => {
      if (montado.current) {
        setMensagem(erro instanceof Error ? erro.message : 'Não foi possível carregar os consentimentos. Recarregue esta página.');
      }
    });
    return () => { montado.current = false; };
  }, [carregar]);

  async function executar(acao: () => Promise<string>) {
    if (operacao.current) return;
    operacao.current = true;
    setOcupado(true);
    setMensagem('');
    try {
      const aviso = await acao();
      await carregar();
      if (montado.current) setMensagem(aviso);
    } catch (erro: unknown) {
      if (montado.current) setMensagem(erro instanceof Error ? erro.message : 'Não foi possível concluir. Nada foi alterado.');
    } finally {
      operacao.current = false;
      if (montado.current) setOcupado(false);
    }
  }

  function conceder() {
    if (!alvo) return;
    const titular = alvo;
    void executar(async () => {
      const corpo = corpoDaConcessao({
        personId: titular.personId, purpose: FINALIDADE,
        manifestedAt: manifestadoEm, expiresAt: validade, reason: motivo,
      });
      const saida = await api<{ jaAplicado?: boolean }>(base, { method: 'POST', body: JSON.stringify(corpo) });
      if (montado.current) { setAlvo(null); setManifestadoEm(''); setValidade(''); setMotivo(''); }
      return saida.jaAplicado
        ? 'Este consentimento já estava registrado com os mesmos dados. Nada foi alterado, e nenhum e-mail foi enviado.'
        : 'Consentimento registrado para ' + titular.nome + '. Nenhum e-mail foi enviado.';
    });
  }

  function revogar(linha: LinhaDaTela) {
    void executar(async () => {
      const corpo = corpoDaRevogacao({ personId: linha.personId, purpose: FINALIDADE, reason: motivo });
      await api(base + '/revocation', { method: 'POST', body: JSON.stringify(corpo) });
      return 'Consentimento de ' + linha.nome + ' revogado. A revogação vale a partir de agora, inclusive para lotes já preparados.';
    });
  }

  function verTrilha(linha: LinhaDaTela) {
    void executar(async () => {
      const resposta = await api<Trilha>(base + '/' + encodeURIComponent(linha.personId) + '/history');
      if (montado.current) setTrilha(resposta);
      return 'Trilha de ' + linha.nome + ' carregada.';
    });
  }

  const impedido = ocupado || !pronto;

  return (
    <main className={styles.tela}>
      <h1>Consentimento de comunicação com autores</h1>
      <p className={styles.aviso} role="note">
        <strong>Esta tela não envia e-mail.</strong> Ela registra, revoga e audita o consentimento específico
        de comunicação em lote com autores científicos. O envio em lote para públicos de autores continua
        recusado pelo servidor enquanto o controle não estiver completo e comprovado. Autoria não é
        consentimento, ter e-mail não é consentimento e participar do evento não é consentimento.
      </p>

      {mensagem ? <p role="status">{mensagem}</p> : null}

      {resumo ? (
        <p>
          {resumo.autorizados} de {resumo.total} registros autorizam o envio agora.
          Autores sem registro aparecem abaixo como <em>nunca registrou consentimento</em>.
        </p>
      ) : null}

      <div className={styles.tabelaEnvolvente}>
        <table className={styles.tabela}>
          <caption>Autores do evento e situação do consentimento</caption>
          <thead>
            <tr>
              <th scope="col">Titular</th>
              <th scope="col">Situação</th>
              <th scope="col">Procedência</th>
              <th scope="col">Manifestado em</th>
              <th scope="col">Revogado em</th>
              <th scope="col">Validade</th>
              <th scope="col">Ações</th>
            </tr>
          </thead>
          <tbody>
            {linhas.length === 0 ? (
              <tr><td colSpan={7}>{pronto ? 'Nenhum autor com autoria registrada neste evento.' : 'Carregando…'}</td></tr>
            ) : linhas.map(linha => (
              <tr key={linha.personId}>
                <td>{linha.nome}</td>
                <td className={linha.permitido ? styles.autorizado : styles.recusado}>{linha.rotulo}</td>
                <td>{linha.procedencia}</td>
                <td>{dataLegivel(linha.grantedAt)}</td>
                <td>{dataLegivel(linha.revokedAt)}</td>
                <td>{dataLegivel(linha.expiresAt)}</td>
                <td>
                  <div className={styles.acoes}>
                    <button type="button" disabled={impedido} onClick={() => { setAlvo(linha); setTrilha(null); }}>
                      {linha.temRegistro ? 'Registrar novamente' : 'Registrar'}
                    </button>
                    {linha.permitido ? (
                      <button type="button" disabled={impedido} onClick={() => revogar(linha)}>Revogar</button>
                    ) : null}
                    <button type="button" disabled={impedido} onClick={() => verTrilha(linha)}>Ver trilha</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {alvo ? (
        <form className={styles.formulario} onSubmit={evento => { evento.preventDefault(); conceder(); }}>
          <h2>Registrar consentimento de {alvo.nome}</h2>
          <p>
            Informe <strong>quando o titular manifestou</strong> o consentimento, e não quando você está
            registrando. É esse instante que vale como base legal, e é ele que impede que um pedido repetido
            desfaça uma revogação posterior.
          </p>
          <label className={styles.campo}>
            <span>Manifestado em (obrigatório)</span>
            <input type="datetime-local" required value={manifestadoEm} onChange={evento => setManifestadoEm(evento.target.value)} />
          </label>
          <label className={styles.campo}>
            <span>Validade (opcional)</span>
            <input type="datetime-local" value={validade} onChange={evento => setValidade(evento.target.value)} />
          </label>
          <label className={styles.campo}>
            <span>Como foi colhido (opcional, até 200 caracteres)</span>
            <input type="text" maxLength={200} value={motivo} onChange={evento => setMotivo(evento.target.value)} />
          </label>
          <div className={styles.acoes}>
            <button type="submit" disabled={impedido}>{ocupado ? 'Aguarde…' : 'Registrar consentimento'}</button>
            <button type="button" disabled={ocupado} onClick={() => setAlvo(null)}>Cancelar</button>
          </div>
        </form>
      ) : null}

      {trilha ? (
        <section className={styles.trilha} aria-label="Trilha do consentimento">
          <h2>Trilha</h2>
          {trilha.divergente ? (
            <p className={`${styles.aviso} ${styles.divergente}`} role="alert">
              <strong>Divergência entre a trilha e o estado vigente.</strong> O histórico e a linha gravada
              discordam, então o envio não deve ser liberado para este titular até que a causa seja apurada.
            </p>
          ) : (
            <p>Trilha e estado vigente concordam.</p>
          )}
          <p>Decisão pela trilha: {rotuloDoMotivo(trilha.decisao.pelaRazao.motivo)}.</p>
          <ol>
            {trilha.entradas.map((entrada, indice) => (
              <li key={`${entrada.occurredAt ?? 'sem-instante'}-${indice}`}>
                {entrada.kind === 'GRANTED' ? 'Consentiu' : 'Revogou'} em {dataLegivel(entrada.occurredAt)} —{' '}
                {rotuloDaProcedencia(entrada.source)}
                {entrada.reason ? ` — ${entrada.reason}` : ''}
                {entrada.registradoEm ? ` (registrado em ${dataLegivel(entrada.registradoEm)})` : ''}
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => setTrilha(null)}>Fechar trilha</button>
        </section>
      ) : null}
    </main>
  );
}
