import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const compile = (path) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;

const code128Module = moduleUrl(compile('../lib/code128.ts'));
const metricsModule = moduleUrl(compile('../lib/label-text-metrics.ts'));
const layoutSource = compile('../lib/credential-label-layout.ts')
  .replace(/from ['"]\.\/label-text-metrics['"]/u, `from ${JSON.stringify(metricsModule)}`)
  .replace(/from ['"]\.\/code128['"]/u, `from ${JSON.stringify(code128Module)}`);
const layoutModule = moduleUrl(layoutSource);
const reactModule = moduleUrl('export const useMemo = (factory) => factory();');
const jsxModule = moduleUrl('export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;');
const componentSource = compile('../components/credential-barcode.tsx')
  .replace(/from ['"]react['"]/u, `from ${JSON.stringify(reactModule)}`)
  .replace(/from ['"]react\/jsx-runtime['"]/u, `from ${JSON.stringify(jsxModule)}`)
  .replace(/from ['"]\.\.\/lib\/code128['"]/u, `from ${JSON.stringify(code128Module)}`);
const { default: CredentialBarcode } = await import(moduleUrl(componentSource));
const { CODE128_QUIET_ZONE_MODULES, code128Modules } = await import(code128Module);
const { credentialLabelLayout } = await import(layoutModule);
const { issueBarcodeValue, issueCheckInCode, verifyBarcodeValue } =
  await import(moduleUrl(compile('../../api/src/check-in-policy.ts')));

test('SVG incorpora zonas silenciosas simétricas no viewBox sem alterar o payload', () => {
  const value = 'EVB1.preview';
  const symbol = code128Modules(value);
  const symbolWidth = [...symbol].reduce((total, width) => total + Number(width), 0);
  const svg = CredentialBarcode({ value });
  const [x, y, width, height] = svg.props.viewBox.split(' ').map(Number);

  assert.equal(CODE128_QUIET_ZONE_MODULES, 10);
  assert.equal(x, -CODE128_QUIET_ZONE_MODULES);
  assert.equal(y, 0);
  assert.equal(width, symbolWidth + CODE128_QUIET_ZONE_MODULES * 2);
  assert.equal(height, 40);
  assert.equal(svg.props.preserveAspectRatio, 'xMidYMid meet');
});

test('tokens Code128 emitidos pelo backend medem o mesmo módulo físico que o SVG renderiza', () => {
  const eventId = 'event-label-741';
  const secret = 'test-secret-with-at-least-32-characters';
  const reservations = ['1234567890', 'clx2z4q6m8n0p1r3t5v7x9bc'];

  for (const reservationId of reservations) {
    const barcode = issueBarcodeValue(eventId, reservationId, secret);
    const qr = issueCheckInCode(eventId, reservationId, secret);
    assert.equal(verifyBarcodeValue(eventId, barcode, secret), reservationId);
    const encoded = code128Modules(barcode);
    const encodedUnits = [...encoded].reduce((total, width) => total + Number(width), 0);
    const label = {
      eventName: '',
      name: null,
      company: null,
      category: null,
      lines: [],
      protocol: 'TEST',
      qr,
      barcode,
      codeMode: 'BOTH',
      widthMm: 100,
      heightMm: 50,
    };
    const layout = credentialLabelLayout(label);
    const symbolModules = encodedUnits + CODE128_QUIET_ZONE_MODULES * 2;
    const expectedModuleWidth = Math.min(
      layout.barcodeWidthMm / symbolModules,
      layout.barcodeHeight / 40,
    );

    assert.equal(layout.bothCodes, true);
    assert.equal(layout.barcodeSymbolModules, symbolModules);
    assert.equal(layout.barcodeModuleWidthMm, expectedModuleWidth);
    assert.equal(layout.barcodeQuietZoneMm, expectedModuleWidth * CODE128_QUIET_ZONE_MODULES);
    if (layout.fitWarning) {
      assert.ok(layout.barcodeModuleWidthMm < 0.25
        || layout.barcodeHeight > layout.barcodeAvailableHeightMm,
      'um bloqueio deve corresponder a restrição ótica ou de altura mensurável');
    } else {
      assert.ok(layout.barcodeModuleWidthMm >= 0.25);
      assert.ok(layout.barcodeQuietZoneMm >= 2.5);
      assert.ok(layout.barcodeHeight <= layout.barcodeAvailableHeightMm);
    }
  }
});

test('diagnóstico mede token CUID realista acima do limite físico sem QR', () => {
  const barcode = issueBarcodeValue(
    'event-label-741',
    'clx2z4q6m8n0p1r3t5v7x9bc',
    'test-secret-with-at-least-32-characters',
  );
  const layout = credentialLabelLayout({
    eventName: '',
    name: null,
    company: null,
    category: null,
    lines: [],
    protocol: 'TEST',
    qr: null,
    barcode,
    codeMode: 'BARCODE',
    widthMm: 100,
    heightMm: 50,
  });

  assert.equal(verifyBarcodeValue(
    'event-label-741',
    barcode,
    'test-secret-with-at-least-32-characters',
  ), 'clx2z4q6m8n0p1r3t5v7x9bc');
  assert.equal(layout.fitWarning, true);
  assert.ok(layout.barcodeRequiredWidthMm > layout.barcodeWidthMm);
  assert.ok(layout.barcodeModuleWidthMm < 0.25);
  assert.ok(layout.barcodeHeight <= layout.barcodeAvailableHeightMm);
});

test('símbolo curto não cresce indefinidamente na prévia de etiqueta baixa e larga', () => {
  const layout = credentialLabelLayout({
    eventName: '', name: null, company: null, category: null, lines: [],
    protocol: 'TEST', qr: null, barcode: '12345678', codeMode: 'BARCODE',
    widthMm: 100, heightMm: 20,
  });
  assert.equal(layout.fitWarning, false);
  assert.ok(layout.barcodeHeight <= 12 + 1e-6);
  assert.ok(layout.codesRowHeight <= layout.barcodeAvailableHeightMm);
  assert.ok(layout.barcodeModuleWidthMm >= 0.25);
  assert.ok(layout.barcodeQuietZoneMm >= 2.5);
});

test('alias numérico real do backend cabe no padrão 80x30 com QR e zonas silenciosas', async () => {
  const { compactCredentialAlias } = await import(moduleUrl(compile('../../api/src/compact-credential-policy.ts')));
  const secret = 'test-secret-with-at-least-32-characters';
  const reservation = 'clx2z4q6m8n0p1r3t5v7x9bc';
  const barcode = compactCredentialAlias('event-label-741', 'org-label-741', reservation, secret);
  const qr = issueCheckInCode('event-label-741', reservation, secret);
  const layout = credentialLabelLayout({
    eventName: 'EXPO', name: 'ANA SILVA', company: 'ACME', category: null, lines: [],
    protocol: 'TEST', qr, barcode, codeMode: 'BOTH', widthMm: 80, heightMm: 30,
  });
  assert.equal(barcode.length, 32);
  assert.equal(layout.barcodeSymbolModules, 231);
  assert.equal(layout.bothCodes, true);
  assert.equal(layout.barcodeFitsOptically, true);
  assert.ok(layout.barcodeModuleWidthMm >= 0.25);
  assert.ok(layout.barcodeQuietZoneMm >= 2.5);
  assert.ok(layout.qrSize >= 12);
  assert.equal(layout.fitWarning, false);
});
