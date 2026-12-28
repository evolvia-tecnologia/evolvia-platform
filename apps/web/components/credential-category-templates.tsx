'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import CredentialLabel, { type CredentialLabelData } from './credential-label';
import type { LabelSettings } from './credential-label-settings';
import styles from './credential-category-templates.module.css';

export type LabelFieldStyle = { align: 'left' | 'center' | 'right'; bold: boolean; color: string; fontFamily?: 'sans' | 'serif' | 'mono'; fontSizeMm?: number };
export type CategoryLabelTemplate = { categoryId: string; fields: string[]; styles?: Record<string, LabelFieldStyle> };
const DEFAULT_STYLE: LabelFieldStyle = { align: 'left', bold: false, color: '#111827' };
// Sem estilo salvo, o QR legado permanece centralizado também no seletor da prévia.
const DEFAULT_QR_STYLE: LabelFieldStyle = { ...DEFAULT_STYLE, align: 'center' };
// Cores com contraste >= 4,5:1 em etiqueta de papel branco.
const COLORS = [{ value: '#111827', label: 'Preto' }, { value: '#1d4ed8', label: 'Azul' }, { value: '#065f46', label: 'Verde' }, { value: '#9a3412', label: 'Laranja' }, { value: '#7c2d12', label: 'Marrom' }, { value: '#6b21a8', label: 'Roxo' }, { value: '#be123c', label: 'Vermelho' }];
const FONT_FAMILIES = [{ value: 'sans', label: 'Sem serifa' }, { value: 'serif', label: 'Com serifa' }, { value: 'mono', label: 'Monoespaçada' }] as const;
const FONT_SIZES_MM = [2, 2.5, 3, 3.5, 4, 4.5, 5, 6] as const;
type Field = { code: string; label: string; appliesToCategoryIds?: string[] };
type Category = { id: string; name: string };
const DEFAULT = ['preferred_name', 'institution', 'city_state', 'qr'];
const FALLBACK: Field[] = [
  { code: 'preferred_name', label: 'Nome para crachá (como gostaria de ser chamado)' },
  { code: 'institution', label: 'Empresa' },
  { code: 'city_state', label: 'Cidade / Estado' },
  { code: 'qr', label: 'Código QR' },
  { code: 'barcode', label: 'Código de barras' },
  { code: 'job_title', label: 'Cargo / função' },
];
// Os códigos de exemplo têm o MESMO comprimento dos reais: o QR assinado (EVQ1) e o
// alias compacto de 32 dígitos do código de barras. Assim a prévia oficial calcula o
// mesmo layout (largura Code 128, zona silenciosa, bloqueio) do posto, do totem e da
// reimpressão. Nunca usar um marcador curto: ele esconderia uma etiqueta que não cabe.
export const PREVIEW_QR_SAMPLE = `EVQ1.${'a'.repeat(25)}.${'0123456789abcdef'.repeat(4)}`;
export const PREVIEW_BARCODE_SAMPLE = '92' + '720485193640271859304627185041';
const SAMPLES: Record<string, string> = {
  preferred_name: 'Ana Pesquisadora', full_name: 'Ana Beatriz Martins',
  institution: 'Empresa Exemplo', city_state: 'Osasco / SP', job_title: 'Palestrante',
};

export default function CredentialCategoryTemplates({
  eventId, categories, fields, templates, widthMm, heightMm, labelConfig, organizer, onSaved, onError,
}: {
  eventId: string;
  categories: Category[];
  fields: Field[];
  templates: CategoryLabelTemplate[];
  widthMm: number;
  heightMm: number;
  labelConfig?: LabelSettings | null;
  organizer: boolean;
  onSaved: (template: CategoryLabelTemplate) => void;
  onError: (message: string) => void;
}) {
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '');
  const [draft, setDraft] = useState<string[]>([...DEFAULT]);
  const [selectedField, setSelectedField] = useState('');
  const [format, setFormat] = useState<Record<string, LabelFieldStyle>>({});
  const [busy, setBusy] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const inFlight = useRef<number | null>(null);
  const session = useRef(0);
  const savedTemplate = templates.find((item) => item.categoryId === categoryId);

  useEffect(() => {
    if (!categories.some((category) => category.id === categoryId)) setCategoryId(categories[0]?.id ?? '');
  }, [categories, categoryId]);
  useEffect(() => {
    session.current += 1;
    // Um POST antigo não pode bloquear a edição de outro evento/categoria.
    inFlight.current = null;
    setBusy(false);
    setIsEditing(false);
    setDraft(savedTemplate ? [...savedTemplate.fields] : [...DEFAULT]);
    setFormat(savedTemplate?.styles ? { ...savedTemplate.styles } : {});
    setSelectedField('');
    return () => {
      // Ao desmontar (inclusive key={eventId}), invalidar o POST da sessão antiga.
      // Sem isto, a resposta tardia poderia chamar onSaved no contexto de outro evento.
      session.current += 1;
      inFlight.current = null;
    };
  }, [eventId, categoryId, savedTemplate]);

  const choices = [...fields, ...FALLBACK]
    .filter((field) =>
      !field.appliesToCategoryIds?.length || field.appliesToCategoryIds.includes(categoryId))
    .filter((field, index, all) => all.findIndex((candidate) => candidate.code === field.code) === index);
  const available = choices.filter((field) => !draft.includes(field.code) && field.code !== 'qr' && field.code !== 'barcode');
  const hasQr = draft.includes('qr');
  const hasBarcode = draft.includes('barcode');
  const categoryCodeMode = hasQr && hasBarcode ? 'BOTH' : hasQr ? 'QR' : hasBarcode ? 'BARCODE' : 'NONE';
  function changeCodeMode(mode: 'QR' | 'BARCODE' | 'BOTH' | 'NONE') {
    const codes = mode === 'BOTH' ? ['qr', 'barcode'] : mode === 'QR' ? ['qr'] : mode === 'BARCODE' ? ['barcode'] : [];
    const firstCode = draft.findIndex((field) => field === 'qr' || field === 'barcode');
    const withoutCodes = draft.filter((field) => field !== 'qr' && field !== 'barcode');
    if (withoutCodes.length + codes.length > 12) {
      onError('A etiqueta admite até 12 itens. Remova um campo antes de selecionar dois códigos.');
      return;
    }
    const index = firstCode < 0 ? Math.min(3, withoutCodes.length) : Math.min(firstCode, withoutCodes.length);
    setDraft([...withoutCodes.slice(0, index), ...codes, ...withoutCodes.slice(index)]);
    setSelectedField('');
    setIsEditing(true);
  }
  const move = (index: number, step: number) => {
    setIsEditing(true);
    setDraft((current) => {
    const next = [...current];
    const target = index + step;
    if (target < 0 || target >= next.length) return current;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
    });
  };
  const display = (code: string) => choices.find((field) => field.code === code)?.label ?? code;
  // Códigos customizados como "constructor" não devem herdar valores de Object.prototype.
  const ownStyle = (code: string): LabelFieldStyle | undefined =>
    Object.prototype.hasOwnProperty.call(format, code) ? format[code] : undefined;
  const sample = (code: string): string =>
    Object.prototype.hasOwnProperty.call(SAMPLES, code) ? SAMPLES[code] : display(code);
  const changeStyle = (code: string, patch: Partial<LabelFieldStyle>) => {
    setIsEditing(true);
    setFormat((current) => ({
      ...current,
      [code]: { ...(Object.prototype.hasOwnProperty.call(current, code) ? current[code] : DEFAULT_STYLE), ...patch },
    }));
  };
  // A impressão utiliza o modelo persistido da categoria ou, se ausente,
  // a configuração histórica de etiqueta do evento (CheckInService).
  // Ao editar, mostramos na MESMA prévia o rascunho, sinalizando que não está em uso.
  const selectedCategory = categories.find((item) => item.id === categoryId);
  const visibleTemplate = isEditing ? { fields: draft, styles: format } : savedTemplate;
  const legacyValue = (code: string): string =>
    Object.prototype.hasOwnProperty.call(SAMPLES, code) ? SAMPLES[code] : '';
  // Dados legados incompletos usam os mesmos padrões seguros da política de impressão.
  const legacyCodeMode = labelConfig?.codeMode === 'BARCODE' || labelConfig?.codeMode === 'BOTH'
    ? labelConfig.codeMode : 'QR';
  const legacyExtraFields = Array.isArray(labelConfig?.extraFields) ? labelConfig.extraFields : [];
  const preview: CredentialLabelData = visibleTemplate ? {
    eventName: 'Exemplo de evento', name: null, company: null, lines: [], category: null,
    protocol: 'EXEMPLO-0001',
    qr: visibleTemplate.fields.includes('qr') ? PREVIEW_QR_SAMPLE : null,
    barcode: visibleTemplate.fields.includes('barcode') ? PREVIEW_BARCODE_SAMPLE : null, widthMm, heightMm,
    orderedContent: visibleTemplate.fields.map((code) => ({
      code, kind: code === 'qr' ? 'qr' as const : code === 'barcode' ? 'barcode' as const : 'text' as const,
      value: code === 'qr' || code === 'barcode' ? '' : sample(code),
      style: Object.prototype.hasOwnProperty.call(visibleTemplate.styles ?? {}, code)
        ? visibleTemplate.styles?.[code] : undefined,
    })),
  } : {
    eventName: 'Exemplo de evento',
    name: labelConfig?.showName !== false ? legacyValue(labelConfig?.nameField ?? 'preferred_name') || SAMPLES.preferred_name : null,
    company: labelConfig?.showCompany !== false ? legacyValue(labelConfig?.companyField ?? 'institution') || null : null,
    lines: legacyExtraFields.map(legacyValue).filter(Boolean),
    category: labelConfig?.showCategory !== false ? selectedCategory?.name ?? 'Categoria' : null,
    protocol: 'EXEMPLO-0001', codeMode: legacyCodeMode,
    qr: legacyCodeMode === 'BARCODE' ? null : PREVIEW_QR_SAMPLE,
    barcode: legacyCodeMode === 'QR' ? null : PREVIEW_BARCODE_SAMPLE,
    widthMm, heightMm,
  };

  async function save() {
    const currentSession = session.current;
    if (inFlight.current === currentSession || !organizer || !categoryId || !isEditing) return;
    inFlight.current = currentSession;
    setBusy(true);
    const targetId = categoryId;
    const chosen = [...draft];
    const styles: Record<string, LabelFieldStyle> = Object.fromEntries(
      chosen.flatMap((code): [string, LabelFieldStyle][] => {
        const style = ownStyle(code);
        return style ? [[code, style]] : [];
      }),
    );
    try {
      const result = await api<CategoryLabelTemplate>(
        `/events/${encodeURIComponent(eventId)}/desk/labels/categories/${encodeURIComponent(targetId)}`,
        { method: 'POST', body: JSON.stringify({ fields: chosen, styles }) },
      );
      if (currentSession !== session.current || targetId !== categoryId) return;
      // Resposta vazia ou inválida não confirma persistência; não atualizar a prévia.
      if (!result || result.categoryId !== targetId || !Array.isArray(result.fields)
        || result.fields.some((field) => typeof field !== 'string')) {
        throw new Error('O servidor não confirmou o modelo da categoria selecionada.');
      }
      // Confirm the API persisted the exact field order and every requested style.
      // Never present a local draft as "saved" when an older API silently ignores styles.
      const confirmedStyles = result.styles;
      if (result.fields.length !== chosen.length
        || result.fields.some((field, index) => field !== chosen[index])
        || !confirmedStyles || typeof confirmedStyles !== 'object' || Array.isArray(confirmedStyles)
        || Object.keys(confirmedStyles).length !== Object.keys(styles).length
        || Object.entries(styles).some(([code, expected]) => {
          const actual = Object.prototype.hasOwnProperty.call(confirmedStyles, code) ? confirmedStyles[code] : undefined;
          return !actual || actual.align !== expected.align || actual.bold !== expected.bold
            || actual.color !== expected.color || actual.fontFamily !== expected.fontFamily
            || actual.fontSizeMm !== expected.fontSizeMm;
        })) {
        throw new Error('O servidor não confirmou a persistência dos campos e estilos da etiqueta.');
      }
      onSaved({ categoryId: targetId, fields: [...result.fields], styles: confirmedStyles });
    } catch {
      if (currentSession === session.current) {
        // Nunca exibir mensagens brutas da API (stack, SQL, identificadores ou PII).
        onError('Não foi possível salvar o modelo da etiqueta. Confira os campos e tente novamente.');
      }
    } finally {
      // Resposta antiga nunca deve destravar um POST da nova sessão.
      if (inFlight.current === currentSession) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  }

  return <section className={styles.section} aria-labelledby="category-badge-title">
    <header>
      <h3 id="category-badge-title">Modelos de etiquetas por categoria</h3>
      <p>Defina o que será impresso no crachá de cada categoria. Você não precisa ter participantes inscritos para configurar.</p>
    </header>
    {categories.length === 0
      ? <p role="status">Crie uma categoria em Inscrições e vendas para configurar sua etiqueta.</p>
      : <>
        <label className={styles.category}>Categoria do evento
          <select value={categoryId} disabled={busy} onChange={(event) => { setIsEditing(false); setCategoryId(event.target.value); }}>
            {categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}
          </select>
        </label>
        <div className={styles.columns}>
          <div className={styles.editor}>
            <h4>Campos da etiqueta</h4>
            {!savedTemplate && <p role="status">
              Esta categoria utiliza a etiqueta histórica enquanto não existir modelo personalizado salvo.
              Configure os campos aqui e salve para ativar o modelo da categoria. O tamanho do papel permanece compartilhado.
            </p>}
            {!savedTemplate && !isEditing && <button type="button" disabled={busy || !organizer}
              onClick={() => setIsEditing(true)}>Preparar modelo padrão desta categoria</button>}
            <p>Organize de cima para baixo com as setas. Em cada campo, escolha alinhamento, negrito, cor, família e tamanho da fonte. A prévia acompanha as mudanças.</p>
            <fieldset className={styles.codeChoices}>
              <legend>Códigos da etiqueta (campo 4 do modelo padrão)</legend>
              <p>Escolha o que será impresso na mesma prévia e no crachá real da categoria.</p>
              <label>Tipo de código
                <select aria-label="Códigos da etiqueta da categoria" value={categoryCodeMode} disabled={busy || !organizer}
                  onChange={(event) => changeCodeMode(event.target.value as 'QR' | 'BARCODE' | 'BOTH' | 'NONE')}>
                  <option value="QR">Somente QR Code</option>
                  <option value="BARCODE">Somente código de barras</option>
                  <option value="BOTH">Código de barras e QR Code</option>
                  <option value="NONE">Sem código (modelo excepcional)</option>
                </select>
              </label>
            </fieldset>
            {draft.length === 0 && <p>Nenhum campo selecionado. Adicione um campo abaixo.</p>}
            <ol className={styles.fields}>
              {draft.map((code, index) => <li key={code}>
                <span><strong>{index + 1}.</strong> {display(code)}</span>
                <div className={styles.actions} role="group" aria-label={`Alterar a ordem de ${display(code)}`}>
                  <button type="button" disabled={busy || !organizer || index === 0}
                    aria-label={`Subir ${display(code)}`} onClick={() => move(index, -1)}>↑</button>
                  <button type="button" disabled={busy || !organizer || index === draft.length - 1}
                    aria-label={`Descer ${display(code)}`} onClick={() => move(index, 1)}>↓</button>
                  <button type="button" disabled={busy || !organizer}
                    aria-label={`Remover ${display(code)}`}
                    onClick={() => { setIsEditing(true); setDraft((current) => current.filter((item) => item !== code)); }}>Remover</button>
                </div>
                <div className={styles.formatBar} role="group" aria-label={`Formatação de ${display(code)}`}>
                  {code !== 'barcode' && <label>Alinhamento
                    <select aria-label={`Alinhamento de ${display(code)}`} value={(ownStyle(code) ?? (code === 'qr' || code === 'barcode' ? DEFAULT_QR_STYLE : DEFAULT_STYLE)).align}
                      disabled={busy || !organizer} onChange={(event) => changeStyle(code, { align: event.target.value as LabelFieldStyle['align'] })}>
                      <option value="left">À esquerda</option><option value="center">Centralizado</option><option value="right">À direita</option>
                    </select>
                  </label>}
                  {code === 'barcode' && <p>O código de barras fica lado a lado com o QR na largura útil reservada, preservando a proporção do Code128.</p>}
                  {code !== 'qr' && code !== 'barcode' && <>
                    <label className={styles.boldOption}><input type="checkbox" aria-label={`Negrito de ${display(code)}`} disabled={busy || !organizer}
                      checked={(ownStyle(code) ?? DEFAULT_STYLE).bold} onChange={(event) => changeStyle(code, { bold: event.target.checked })} /> Negrito</label>
                    <label>Cor do texto
                      <select aria-label={`Cor de ${display(code)}`} disabled={busy || !organizer}
                        value={(ownStyle(code) ?? DEFAULT_STYLE).color} onChange={(event) => changeStyle(code, { color: event.target.value })}>
                        {COLORS.map((color) => <option key={color.value} value={color.value}>{color.label}</option>)}
                      </select>
                    </label>
                    <label>Tipo de fonte
                      <select aria-label={`Tipo de fonte de ${display(code)}`} disabled={busy || !organizer}
                        value={(ownStyle(code) ?? DEFAULT_STYLE).fontFamily ?? 'sans'}
                        onChange={(event) => changeStyle(code, { fontFamily: event.target.value as LabelFieldStyle['fontFamily'] })}>
                        {FONT_FAMILIES.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}
                      </select>
                    </label>
                    <label>Tamanho da fonte
                      <select aria-label={`Tamanho da fonte de ${display(code)}`} disabled={busy || !organizer}
                        value={(ownStyle(code) ?? DEFAULT_STYLE).fontSizeMm ?? ''}
                        onChange={(event) => changeStyle(code, { fontSizeMm: event.target.value ? Number(event.target.value) : undefined })}>
                        <option value="">Automático</option>
                        {FONT_SIZES_MM.map((mm) => <option key={mm} value={mm}>{mm} mm</option>)}
                      </select>
                    </label>
                  </>}
                </div>
              </li>)}
            </ol>
            <div className={styles.add}>
              <label>Novo campo da ficha
                <select value={selectedField} disabled={busy || !organizer} onChange={(event) => setSelectedField(event.target.value)}>
                  <option value="">Selecione o campo</option>
                  {available.map((field) => <option key={field.code} value={field.code}>{field.label}</option>)}
                </select>
              </label>
              <button type="button" disabled={busy || !organizer || !selectedField || draft.length >= 12}
                onClick={() => { setIsEditing(true); setDraft((current) => [...current, selectedField]); setSelectedField(''); }}>Adicionar campo</button>
            </div>
            <div className={styles.footer}>
              <button type="button" disabled={busy || !organizer}
                onClick={() => { setIsEditing(true); setDraft([...DEFAULT]); setFormat({}); }}>Restaurar padrão</button>
              <button type="button" disabled={busy || !organizer || !isEditing} onClick={() => void save()}>
                {busy ? 'Salvando…' : 'Salvar modelo da categoria'}
              </button>
            </div>
          </div>
          <aside className={styles.preview} aria-label="Prévia do crachá da categoria" tabIndex={0}>
            <h4>Prévia única da impressão · {selectedCategory?.name}</h4>
            <p role="status">{isEditing
              ? 'Rascunho não salvo. A impressão continua usando a configuração anterior até você salvar este modelo.'
              : savedTemplate
                ? 'Modelo salvo e utilizado na impressão desta categoria.'
                : 'Etiqueta histórica em uso nesta categoria (sem modelo próprio salvo).'}</p>
            <p>Dados fictícios para visualização · {widthMm / 10} × {heightMm / 10} cm. Reduzir para caber ativo. A impressão utiliza o mesmo layout e dados reais da inscrição.</p>
            <CredentialLabel label={preview} preview />
          </aside>
        </div>
      </>}
  </section>;
}
