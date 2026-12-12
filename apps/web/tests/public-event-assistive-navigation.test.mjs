import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const [presentation, eva, styles] = await Promise.all([
  readFile(new URL('../components/public-event-presentation.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../components/public-eva-support.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../app/evento/[slug]/page.module.css', import.meta.url), 'utf8'),
]);

function matchingBlock(source, from, opening, closing) {
  let depth = 0;
  for (let index = from; index < source.length; index += 1) {
    if (source[index] === opening) depth += 1;
    else if (source[index] === closing) {
      depth -= 1;
      if (depth === 0) return source.slice(0, index + 1);
    }
  }
  throw new Error('bloco exportado incompleto');
}

function exportedFunction(source, name) {
  const prefix = `export function ${name}`;
  const start = source.indexOf(prefix);
  if (start < 0) throw new Error(`${name} ausente no código-fonte`);
  const signatureEnd = source.indexOf(')', start + prefix.length);
  const bodyStart = source.indexOf('{', signatureEnd);
  return matchingBlock(source.slice(start), bodyStart - start, '{', '}');
}

function loadFunction(source, name) {
  const stripped = stripTypeScriptTypes(exportedFunction(source, name).replace(/^export /, ''));
  // publicPhoneActionHref depends on publicPhoneHref import — provide stub
  if (name === 'publicPhoneActionHref') {
    return new Function('publicPhoneHref', `${stripped}\nreturn ${name};`)((phone) => {
      const value = String(phone ?? '').trim();
      if (!value) return null;
      const digits = value.replace(/\D/g, '');
      if (digits.length < 10) return null;
      return value.startsWith('+') ? `tel:+${digits}` : `tel:${digits}`;
    });
  }
  return new Function(`${stripped}\nreturn ${name};`)();
}

const publicMediaAltText = loadFunction(presentation, 'publicMediaAltText');
const publicSectionHeading = loadFunction(presentation, 'publicSectionHeading');
const publicEmailActionHref = loadFunction(presentation, 'publicEmailActionHref');
const publicPhoneActionHref = loadFunction(presentation, 'publicPhoneActionHref');

test('perfil público expõe fatos nomeados, títulos focáveis e contato acionável seguro', () => {
  assert.match(presentation, /aria-label="Fatos do evento"/u);
  assert.match(presentation, /id="about-title" tabIndex=\{-1\}/u);
  assert.match(presentation, /id="accessibility-title" tabIndex=\{-1\}/u);
  assert.match(presentation, /id="contact-title" tabIndex=\{-1\}/u);
  assert.match(presentation, /publicSectionHeading\(section\.kind, section\.title\)/u);
  assert.match(presentation, /Enviar e-mail para/u);
  assert.match(presentation, /Ligar para/u);
  assert.match(presentation, /publicEmailActionHref/u);
  assert.match(presentation, /publicPhoneActionHref/u);
});

test('mídia decorativa fica sem alternativa e mídia informativa usa texto publicado ou o nome do evento', () => {
  assert.equal(publicMediaAltText({ decorative: true, altText: 'Banner' }, 'Evento'), '');
  assert.equal(publicMediaAltText({ decorative: false, altText: 'Capa oficial' }, 'Evento'), 'Capa oficial');
  assert.equal(publicMediaAltText({ decorative: false, altText: '  ' }, 'Congresso'), 'Congresso');
  assert.match(presentation, /publicMediaAltText\(event\.media\.cover, event\.event\.name\)/u);
  assert.match(presentation, /publicMediaAltText\(event\.media\.logo, event\.event\.name\)/u);
});

test('contato rejeita e-mail/telefone inválidos e formata ações seguras', () => {
  assert.equal(publicEmailActionHref('contato@evento.example'), 'mailto:contato@evento.example');
  assert.equal(publicEmailActionHref('invalido'), null);
  assert.equal(publicPhoneActionHref('+55 (11) 99999-1234'), 'tel:+5511999991234');
  assert.equal(publicPhoneActionHref('123'), null);
  assert.equal(publicSectionHeading('HIGHLIGHT', null), 'Destaque');
  assert.equal(publicSectionHeading('TEXT', 'Programação especial'), 'Programação especial');
});

test('EVA cobre tópicos com grupo nomeado, estado pressionado, anúncio e destino focável', () => {
  assert.match(eva, /role="group"/u);
  assert.match(eva, /aria-label="Dúvidas que a EVA pode orientar"/u);
  assert.match(eva, /aria-pressed=\{selectedTopic === topic\.id\}/u);
  assert.match(eva, /answerRef\.current\?\.focus/u);
  assert.match(eva, /aria-live="polite"/u);
  assert.match(eva, /aria-atomic="true"/u);
  assert.match(eva, /Orientação da EVA: \$\{answer\.title\}/u);
  assert.match(eva, /href=\{`#\$\{answer\.targetId\}`\}/u);
});

test('perfil público mantém teclado, alto contraste e alvo mínimo', () => {
  assert.match(styles, /min-height:\s*44px/u);
  assert.match(styles, /forced-colors:\s*active/u);
  assert.match(styles, /:focus-visible/u);
});
