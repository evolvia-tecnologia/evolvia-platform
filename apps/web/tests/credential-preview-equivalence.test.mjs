import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const compile = (path) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

const code128Module = moduleUrl(compile('../lib/code128.ts'));
const metricsModule = moduleUrl(compile('../lib/label-text-metrics.ts'));
const layoutModule = moduleUrl(compile('../lib/credential-label-layout.ts')
  .replace(/from ['"]\.\/label-text-metrics['"]/u, `from ${JSON.stringify(metricsModule)}`)
  .replace(/from ['"]\.\/code128['"]/u, `from ${JSON.stringify(code128Module)}`));
const { credentialLabelLayout, LABEL_SIZE_PRESETS } = await import(layoutModule);
const { compactCredentialAlias } = await import(moduleUrl(compile('../../api/src/compact-credential-policy.ts')));
const { issueCheckInCode } = await import(moduleUrl(compile('../../api/src/check-in-policy.ts')));

// Extrai as constantes reais da prévia oficial sem montar o componente React.
const editorSource = readFileSync(new URL('../components/credential-category-templates.tsx', import.meta.url), 'utf8');
const sampleSource = (name) => {
  const match = new RegExp(`export const ${name} = ([^;]+);`, 'u').exec(editorSource);
  assert.ok(match, `${name} deve ser exportado pelo editor`);
  return Function(`"use strict"; return (${match[1]});`)();
};
const previewQr = sampleSource('PREVIEW_QR_SAMPLE');
const previewBarcode = sampleSource('PREVIEW_BARCODE_SAMPLE');

const secret = 'test-secret-with-at-least-32-characters';
// CUID real de 25 caracteres, como o identificador persistido da reserva.
const reservationId = 'clx2z4q6m8n0p1r3t5v7x9bcd';
const realBarcode = compactCredentialAlias('event-label-741', 'org-label-741', reservationId, secret);
const realQr = issueCheckInCode('event-label-741', reservationId, secret);

test('a prévia oficial usa exemplos com o formato e o comprimento dos códigos emitidos', () => {
  assert.match(previewBarcode, /^92[0-9]{30}$/u);
  assert.equal(previewBarcode.length, realBarcode.length);
  assert.match(previewQr, /^EVQ1\.[a-z0-9]{10,40}\.[a-f0-9]{64}$/u);
  assert.equal(previewQr.length, realQr.length);
  assert.doesNotMatch(editorSource, /EVB1\.preview|EVQ1\.preview/u,
    'marcadores curtos escondem etiquetas que não cabem no papel');
});

const base = (widthMm, heightMm, qr, barcode) => ({
  eventName: 'EXPO', name: 'ANA SILVA', company: 'ACME', category: 'VIP', lines: [],
  protocol: 'EXEMPLO-0001', codeMode: 'BOTH', qr, barcode, widthMm, heightMm,
});

test('prévia e etiqueta real calculam o mesmo layout em todos os papéis oficiais', () => {
  for (const { preset, widthMm, heightMm } of LABEL_SIZE_PRESETS) {
    for (const codes of [
      { qr: true, barcode: true }, { qr: false, barcode: true }, { qr: true, barcode: false },
    ]) {
      const preview = credentialLabelLayout(base(widthMm, heightMm,
        codes.qr ? previewQr : null, codes.barcode ? previewBarcode : null));
      const real = credentialLabelLayout(base(widthMm, heightMm,
        codes.qr ? realQr : null, codes.barcode ? realBarcode : null));
      const where = `${preset} qr=${codes.qr} barras=${codes.barcode}`;
      assert.equal(preview.fitWarning, real.fitWarning, `${where}: bloqueio divergente`);
      assert.equal(preview.barcodeSymbolModules, real.barcodeSymbolModules, `${where}: módulos`);
      assert.equal(preview.barcodeWidthMm, real.barcodeWidthMm, `${where}: largura das barras`);
      assert.equal(preview.qrSize, real.qrSize, `${where}: tamanho do QR`);
      assert.equal(preview.scale, real.scale, `${where}: escala tipográfica`);
    }
  }
});

test('no padrão 80x30 QR e barras ficam lado a lado e cabem com o alias de 32 dígitos', () => {
  const layout = credentialLabelLayout(base(80, 30, realQr, realBarcode));
  assert.equal(layout.bothCodes, true);
  assert.equal(layout.bottomCodes, true);
  assert.equal(layout.barcodeSymbolModules, 231);
  assert.equal(layout.fitWarning, false);
  assert.ok(layout.barcodeModuleWidthMm >= 0.25);
  assert.ok(layout.qrSize >= 12);
});

test('papel pequeno que não comporta o alias bloqueia a prévia como bloqueará a impressão', () => {
  const preview = credentialLabelLayout(base(60, 30, previewQr, previewBarcode));
  const real = credentialLabelLayout(base(60, 30, realQr, realBarcode));
  assert.equal(real.fitWarning, true);
  assert.equal(preview.fitWarning, true, 'a prévia deve avisar antes de o operador imprimir');
});
