'use client';

import { type CSSProperties, type ReactNode } from 'react';
import PrintSurface from './print-surface';
import CredentialBarcode from './credential-barcode';
import CredentialQr from './credential-qr';
import {
  credentialLabelLayout,
  MIN_BARCODE_MODULE_MM,
  type CredentialLabelData,
} from '../lib/credential-label-layout';
import { CODE128_QUIET_ZONE_MODULES } from '../lib/code128';
import styles from './credential-label.module.css';

export type { CredentialLabelData } from '../lib/credential-label-layout';
export { credentialLabelLayout } from '../lib/credential-label-layout';

const SAFE_FONTS = { sans: 'Arial, Helvetica, sans-serif', serif: 'Georgia, Times New Roman, serif', mono: 'Courier New, monospace' } as const;

export default function CredentialLabel({ label, preview = false }: { label: CredentialLabelData; preview?: boolean }) {
  const lines = Array.isArray(label.lines) ? label.lines : [];
  const layout = credentialLabelLayout(label);
  if (!layout.dimensionsValid) {
    return preview ? <p role="alert">As dimensões da etiqueta são inválidas. Revise a configuração antes de imprimir.</p> : null;
  }
  const {
    ordered, emptyOrdered, firstTextIndex, codesMode, sideQr, bottomCodes, bothCodes,
    missingOrderedQr, missingOrderedBarcode, missingLegacyQr, missingLegacyBarcode,
    scale, qrSize, orderedQrSize, barcodeHeight, barcodeWidthMm, fitWarning,
  } = layout;

  const dimensions = {
    width: `${label.widthMm}mm`,
    height: `${label.heightMm}mm`,
    '--label-scale': scale,
    '--label-qr-size': `${sideQr && ordered ? orderedQrSize : qrSize}mm`,
    '--ordered-qr-size': `${orderedQrSize || qrSize}mm`,
    '--label-barcode-height': `${barcodeHeight}mm`,
    '--label-barcode-width': `${barcodeWidthMm}mm`,
  } as CSSProperties;

  let orderedText: ReactNode[] = [];
  let orderedQrAlign: 'left' | 'center' | 'right' | undefined;
  if (ordered) {
    ordered.forEach((item, index) => {
      if (item.kind === 'qr') {
        if (item.style?.align) orderedQrAlign = item.style.align;
        return;
      }
      if (item.kind === 'barcode') return;
      orderedText.push(<p
        key={`${index}-${item.code}`}
        className={index === firstTextIndex ? styles.orderedFirst : styles.line}
        style={item.style ? {
          textAlign: item.style.align,
          fontWeight: item.style.bold ? 700 : 400,
          color: item.style.color,
          fontFamily: item.style.fontFamily ? SAFE_FONTS[item.style.fontFamily] : undefined,
          fontSize: item.style.fontSizeMm ? `${(item.style.fontSizeMm * scale).toFixed(2)}mm` : undefined,
        } : undefined}
      >{item.value}</p>);
    });
  }

  const qrJustify = orderedQrAlign === 'left' ? 'start' : orderedQrAlign === 'right' ? 'end' : 'center';
  const qrAlignStyle = orderedQrAlign
    ? { justifySelf: qrJustify as 'start' | 'end' | 'center' }
    : undefined;

  const qrNode = label.qr ? (
    <div className={sideQr && ordered ? styles.orderedQr : styles.codes} style={qrAlignStyle} data-a11y-speak="off">
      <CredentialQr code={label.qr} compact />
    </div>
  ) : null;

  const barcodeNode = label.barcode && !layout.invalidBarcode ? (
    <div className={styles.barcode} data-a11y-speak="off"><CredentialBarcode value={label.barcode} /></div>
  ) : null;

  const primeiroCodigo = ordered?.find(item => item.kind === 'qr' || item.kind === 'barcode');
  const barrasPrimeiro = bothCodes && primeiroCodigo?.kind === 'barcode';
  const bottomRow = bottomCodes ? (
    <div className={styles.codesRow} data-codes={codesMode} data-barcode-first={barrasPrimeiro}>
      {bothCodes && !barrasPrimeiro && qrNode}
      {barcodeNode}
      {barrasPrimeiro && qrNode}
    </div>
  ) : null;

  const sheet = <section
    className={preview ? styles.preview : styles.sheet}
    style={dimensions}
    data-codes={codesMode}
    data-qr={sideQr}
    data-barcode={bottomCodes}
    data-fit-warning={fitWarning}
    data-reduce-to-fit={layout.reduceToFit}
    aria-label={preview ? 'Prévia da etiqueta' : 'Etiqueta para impressão'}
  >
    <div className={styles.copy}>
      {!ordered && <p className={styles.event}>{label.eventName}</p>}
      {ordered
        ? orderedText
        : [
          label.name && <h2 key="name">{label.name}</h2>,
          label.company && <p key="company" className={styles.company}>{label.company}</p>,
          ...lines.map((line, index) => <p key={`${index}-${line}`} className={styles.line}>{line}</p>),
          label.category && <p key="category" className={styles.category}>{label.category}</p>,
        ]}
    </div>
    {sideQr ? qrNode : null}
    {bottomRow}
  </section>;

  return preview ? <>
    {fitWarning && <>
      <p role="alert">{emptyOrdered
      ? 'A etiqueta está sem campos preenchidos. Adicione um campo ou QR antes de imprimir.'
      : layout.invalidBarcode ? 'Código de barras inválido. Atualize a credencial antes de imprimir.'
      : missingOrderedQr
      ? 'O código QR da credencial não está disponível. Não imprima esta etiqueta; tente novamente após atualizar a inscrição.'
      : missingOrderedBarcode ? 'O código de barras da categoria não está disponível. Não imprima esta etiqueta; tente novamente após atualizar a inscrição.'
      : missingLegacyQr ? 'O código QR exigido na configuração não está disponível. Não imprima esta etiqueta; tente novamente após atualizar a inscrição.'
      : missingLegacyBarcode ? 'O código de barras exigido na configuração não está disponível. Não imprima esta etiqueta; tente novamente após atualizar a inscrição.'
      : !layout.barcodeFitsOptically
      ? 'As dimensões atuais não comportam os códigos com a legibilidade necessária. Ajuste as dimensões da etiqueta ou revise a distribuição dos elementos.'
      : 'Atenção: mesmo com “Reduzir para caber”, o conteúdo não fica legível nesta dimensão. Aumente a etiqueta ou reduza campos e tamanho da fonte.'}</p>
      {!layout.invalidBarcode && layout.showBarcode && !layout.barcodeFitsOptically && <details>
        <summary>Detalhes técnicos do código de barras</summary>
        <p>
          Code 128 requer módulo mínimo de {MIN_BARCODE_MODULE_MM.toFixed(2)} mm e zona silenciosa de
          {' '}{(CODE128_QUIET_ZONE_MODULES * MIN_BARCODE_MODULE_MM).toFixed(2)} mm por lado.
          Este layout calcula módulo de {layout.barcodeModuleWidthMm.toFixed(2)} mm,
          zona de {layout.barcodeQuietZoneMm.toFixed(2)} mm por lado, largura requerida de
          {' '}{layout.barcodeRequiredWidthMm.toFixed(2)} mm frente a {layout.barcodeWidthMm.toFixed(2)} mm disponíveis,
          e altura de {layout.barcodeEffectiveHeightMm.toFixed(2)} mm frente a
          {' '}{layout.barcodeAvailableHeightMm.toFixed(2)} mm disponíveis.
        </p>
      </details>}
    </>}
    {sheet}
  </> : fitWarning ? null : <PrintSurface widthMm={label.widthMm} heightMm={label.heightMm}>{sheet}</PrintSurface>;
}
