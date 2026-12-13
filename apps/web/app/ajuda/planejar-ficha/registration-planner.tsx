'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';

import { LocalPlannerChoiceGroup } from '../../../components/local-planner-choice-group';
import {
  LocalPlannerShell,
  LocalPlannerSummary,
  type LocalPlannerState,
} from '../../../components/local-planner-shell';
import styles from './planejar-ficha.module.css';

export const PLAN_LABELS = Object.freeze({
  minimum: 'só o mínimo recomendado',
  optional: 'mínimo e categorias opcionais',
  justify: 'há itens que exigem justificativa',
});

export const MINIMUM_FIELDS = Object.freeze([
  {
    id: 'nome-completo',
    label: 'Nome completo',
    purpose: 'Identificar a pessoa inscrita na lista e no atendimento, quando o evento precisa desse reconhecimento.',
  },
  {
    id: 'tratamento',
    label: 'Como deseja ser chamado',
    purpose: 'Respeitar o tratamento na credencial e na comunicação, sem substituir documento.',
  },
  {
    id: 'email',
    label: 'E-mail',
    purpose: 'Devolver a inscrição e enviar avisos operacionais do próprio evento, se essa finalidade existir.',
  },
]);

export const OPTIONAL_GROUPS = Object.freeze([
  {
    id: 'operacao',
    legend: 'Operação do evento',
    items: [
      {
        id: 'categoria-inscricao',
        label: 'Categoria de inscrição',
        purpose: 'Distinguir lotes ou públicos que o evento já oferece, sem inventar categorias nesta página.',
        sensitive: false,
        excessive: false,
      },
      {
        id: 'instituicao',
        label: 'Instituição ou vínculo',
        purpose: 'Apoiar crachá ou programação quando o evento realmente usa esse dado no dia.',
        sensitive: false,
        excessive: false,
      },
      {
        id: 'trilha',
        label: 'Atividade ou trilha já oferecida',
        purpose: 'Alocar vaga em atividade existente. Não peça preferência genérica sem oferta correspondente.',
        sensitive: false,
        excessive: false,
      },
      {
        id: 'acessibilidade',
        label: 'Necessidade de acessibilidade',
        purpose: 'Preparar atendimento concreto. Não serve para perfilar nem para declarar conformidade.',
        sensitive: false,
        excessive: false,
      },
    ],
  },
  {
    id: 'logistica',
    legend: 'Logística e contato extra',
    items: [
      {
        id: 'alimentacao',
        label: 'Restrição alimentar',
        purpose: 'Só faz sentido se houver refeição oferecida. Sem refeição, o pedido tende a ser excessivo.',
        sensitive: false,
        excessive: true,
      },
      {
        id: 'telefone',
        label: 'Telefone',
        purpose: 'Contato urgente além do e-mail. Sem operação que dependa de ligação, o pedido tende a ser excessivo.',
        sensitive: false,
        excessive: true,
      },
      {
        id: 'endereco',
        label: 'Endereço ou CEP',
        purpose: 'Logística presencial ou envio físico. Sem essa finalidade, o pedido tende a ser excessivo.',
        sensitive: false,
        excessive: true,
      },
    ],
  },
  {
    id: 'justificativa',
    legend: 'Dados que exigem justificativa',
    items: [
      {
        id: 'documento',
        label: 'Documento de identificação',
        purpose: 'CPF, RG ou passaporte só entram com necessidade e autorização comprovadas. Na dúvida, não peça.',
        sensitive: true,
        excessive: true,
      },
      {
        id: 'nascimento',
        label: 'Data de nascimento',
        purpose: 'Idade só entra se houver restrição etária real. Caso contrário, o pedido tende a ser excessivo.',
        sensitive: false,
        excessive: true,
      },
      {
        id: 'foto',
        label: 'Foto da pessoa',
        purpose: 'Imagem da pessoa inscrita. Sem credencial com foto ou finalidade equivalente, o pedido tende a ser excessivo.',
        sensitive: false,
        excessive: true,
      },
      {
        id: 'genero',
        label: 'Gênero ou identidade',
        purpose: 'Dado que pode ser sensível. Só planeje se a finalidade for explícita e proporcional.',
        sensitive: true,
        excessive: false,
      },
      {
        id: 'saude',
        label: 'Saúde ou biometria',
        purpose: 'Saúde, condição clínica ou biometria. Sem necessidade e autorização comprovadas, não peça.',
        sensitive: true,
        excessive: true,
      },
    ],
  },
]);

export function emptySelection(): Record<string, boolean> {
  const selected: Record<string, boolean> = {};
  for (const group of OPTIONAL_GROUPS) {
    for (const item of group.items) {
      selected[item.id] = false;
    }
  }
  return selected;
}

export function requiresJustification(item: { sensitive: boolean; excessive: boolean }) {
  return item.sensitive === true || item.excessive === true;
}

export function buildPlan(selected: Record<string, boolean>) {
  const optionals = OPTIONAL_GROUPS.flatMap((group) => group.items);
  const chosen = optionals.filter((item) => selected[item.id] === true);
  const optional = chosen.filter((item) => !requiresJustification(item));
  const justification = chosen.filter((item) => requiresJustification(item));
  let status: 'minimum' | 'optional' | 'justify' = 'minimum';
  if (justification.length > 0) {
    status = 'justify';
  } else if (optional.length > 0) {
    status = 'optional';
  }
  return {
    status,
    label: PLAN_LABELS[status],
    minimum: MINIMUM_FIELDS,
    optional,
    justification,
    minimumCount: MINIMUM_FIELDS.length,
    optionalCount: optional.length,
    justificationCount: justification.length,
    selectedCount: chosen.length,
  };
}

export function summaryStateFor(status: 'minimum' | 'optional' | 'justify'): LocalPlannerState {
  if (status === 'justify') return 'stop';
  if (status === 'optional') return 'ready';
  return 'later';
}

const PLAN_ICONS = {
  minimum: '○',
  optional: '✓',
  justify: '!',
} as const;

function flagLabel(item: { sensitive: boolean; excessive: boolean }) {
  if (item.sensitive && item.excessive) return 'Sensível e potencialmente excessivo';
  if (item.sensitive) return 'Coleta sensível';
  if (item.excessive) return 'Potencialmente excessivo';
  return '';
}

function optionLabel(item: {
  label: string;
  purpose: string;
  sensitive: boolean;
  excessive: boolean;
}) {
  const badges: string[] = [];
  if (item.sensitive) badges.push('Coleta sensível');
  if (item.excessive) badges.push('Potencialmente excessivo');
  return badges.length > 0 ? `${item.label} (${badges.join(' · ')})` : item.label;
}

function optionDescription(item: {
  purpose: string;
  sensitive: boolean;
  excessive: boolean;
}) {
  if (!requiresJustification(item)) return item.purpose;
  return `${item.purpose} ${flagLabel(item)}. Peça justificativa de finalidade sem bloquear o planejamento.`;
}

export default function RegistrationPlanner() {
  const [selected, setSelected] = useState(emptySelection);

  const plan = useMemo(() => buildPlan(selected), [selected]);
  const summaryState = summaryStateFor(plan.status);

  function selectedValuesFor(groupId: string) {
    const group = OPTIONAL_GROUPS.find((candidate) => candidate.id === groupId);
    if (!group) return [];
    return group.items
      .map((item) => item.id)
      .filter((id) => selected[id] === true);
  }

  function updateGroup(groupId: string, values: string[]) {
    const group = OPTIONAL_GROUPS.find((candidate) => candidate.id === groupId);
    if (!group) return;
    const allowed = new Set(values);
    setSelected((current) => {
      const next = { ...current };
      for (const item of group.items) {
        next[item.id] = allowed.has(item.id);
      }
      return next;
    });
  }

  function resetPlan() {
    setSelected(emptySelection());
  }

  return (
    <LocalPlannerShell
      eyebrow="AJUDA PÚBLICA · PLANEJAMENTO LOCAL"
      title="Planeje os campos mínimos da ficha de inscrição"
      description="Use este planejador no navegador, em português do Brasil, para decidir o que pedir na ficha — antes de configurá-la. Nome completo, como deseja ser chamado e e-mail já entram como mínimo recomendado. Categorias opcionais são escolhas locais, sem texto livre. Nada aqui coleta dado pessoal, autentica, envia ou guarda o plano."
    >
      <div className={styles.layout}>
        <div className={styles.questions}>
          <div className={styles.notice} role="note">
            <strong>Orientação local — minimização e finalidade, sem aconselhamento jurídico.</strong>
            <span>
              O plano vive só na memória desta página e some ao recarregar ou ao
              reiniciar. Não há conta, cookie, armazenamento local, telemetria nem
              chamada de rede. Esta ferramenta não configura a ficha real e
              não afirma conformidade. Não substitui a minuta de Privacidade. A
              decisão de pedir um dado continua humana.
            </span>
          </div>

          <section className={styles.plannerIntro} aria-labelledby="planner-title">
            <h2 id="planner-title">Planejador local da ficha mínima</h2>
            <p className={styles.plannerLead}>
              Os três campos mínimos permanecem no resumo. Marque só categorias
              contextuais com finalidade. Não há campo de texto nem envio.
            </p>
          </section>

          <section className={styles.minimumGroup} aria-labelledby="minimum-fields-title">
            <h2 id="minimum-fields-title">Campos mínimos recomendados</h2>
            <p className={styles.groupLead}>
              Estes três campos já entram no plano de planejamento. Não podem ser
              removidos do resumo. Não são campos para preencher dados reais aqui.
            </p>
            <ul className={styles.minimumList}>
              {MINIMUM_FIELDS.map((item) => (
                <li key={item.id} className={styles.minimumItem}>
                  <p className={styles.itemTitle}>
                    {item.label}
                    <span className={styles.fixedBadge}>Fixo no plano mínimo</span>
                  </p>
                  <p className={styles.itemHelp}>{item.purpose}</p>
                </li>
              ))}
            </ul>
          </section>

          {OPTIONAL_GROUPS.map((group) => (
            <LocalPlannerChoiceGroup
              key={group.id}
              mode="checkbox"
              legend={group.legend}
              name={`registration-${group.id}`}
              options={group.items.map((item) => ({
                value: item.id,
                label: optionLabel(item),
                description: optionDescription(item),
              }))}
              values={selectedValuesFor(group.id)}
              onChange={(values) => updateGroup(group.id, values)}
            />
          ))}
        </div>

        <aside className={styles.result} aria-label="Resumo do planejamento">
          <LocalPlannerSummary state={summaryState} title="Resumo do plano">
            <p className={styles.planLabel} data-plan={plan.status}>
              <span className={styles.planIcon} aria-hidden="true">{PLAN_ICONS[plan.status]}</span>
              {plan.label}
            </p>
            <p className={styles.planCount}>
              {plan.minimumCount} campos mínimos.
              {' '}{plan.optionalCount} {plan.optionalCount === 1 ? 'categoria opcional' : 'categorias opcionais'}.
              {' '}{plan.justificationCount} {plan.justificationCount === 1 ? 'item exige justificativa' : 'itens exigem justificativa'}.
            </p>
            {plan.justificationCount > 0 ? (
              <p className={styles.planWarning}>
                Há itens selecionados que pedem justificativa de finalidade. O aviso
                não bloqueia o planejamento e não é aconselhamento jurídico.
              </p>
            ) : null}
            <p className={styles.listHeading}>Mínimo recomendado — Não pode ser removido</p>
            <ul className={styles.planList}>
              {plan.minimum.map((item) => <li key={item.id}>{item.label}</li>)}
            </ul>
            {plan.optional.length > 0 ? (
              <>
                <p className={styles.listHeading}>Opcional com finalidade operacional</p>
                <ul className={styles.planList}>
                  {plan.optional.map((item) => <li key={item.id}>{item.label}</li>)}
                </ul>
              </>
            ) : null}
            {plan.justification.length > 0 ? (
              <>
                <p className={styles.listHeading}>Exige justificativa — não bloqueia o uso</p>
                <ul className={styles.planList}>
                  {plan.justification.map((item) => (
                    <li key={item.id}>
                      {item.label}
                      {item.sensitive ? ' — coleta sensível' : ''}
                      {item.excessive ? ' — potencialmente excessivo' : ''}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </LocalPlannerSummary>

          <div className={styles.boundary} role="note">
            <h2 id="limites-title">Limites desta página</h2>
            <p>
              O resumo é uma leitura local e determinística. Itens sensíveis ou
              potencialmente excessivos pedem justificativa de finalidade e
              não bloqueiam o uso. Continue pelas rotas públicas já existentes; nada
              nesta página abre a ficha autenticada nem substitui Termos e Privacidade.
            </p>
            <ul className={styles.nextLinks}>
              <li><Link href="/eventos">Explorar eventos</Link></li>
              <li><Link href="/">Voltar ao início</Link></li>
              <li><Link href="/privacidade">Ler a minuta de Privacidade</Link></li>
              <li><Link href="/termos-de-uso">Ler a minuta de Termos de Uso</Link></li>
            </ul>
          </div>

          <button type="button" className={styles.restart} onClick={resetPlan}>
            Reiniciar plano
          </button>
        </aside>
      </div>
    </LocalPlannerShell>
  );
}
