import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const [catalog, catalogStyles, card] = await Promise.all([
  readFile(new URL('../app/eventos/page.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../app/eventos/page.module.css', import.meta.url), 'utf8'),
  readFile(new URL('../components/public-event-card.tsx', import.meta.url), 'utf8'),
]);

test('formulário de busca tem nome, instrução e período/filtros acessíveis', () => {
  assert.match(catalog, /role="search" aria-label="Buscar eventos publicados" aria-describedby="discovery-search-help discovery-active-filters"/u);
  assert.match(catalog, /id="discovery-search-help"/u);
  assert.match(catalog, /id="discovery-active-filters" className=\{styles\.filterStatus\} role="status"/u);
  assert.match(catalog, /function periodLabel\(period: DiscoveryPeriod\): string/u);
  assert.match(catalog, /function describeActiveFilters\(/u);
  assert.match(catalog, /Filtros ativos: \$\{activeFiltersSummary\}\./u);
  assert.match(catalog, /Período atual: \$\{periodLabel\(period\)\}\./u);
});

test('título e contagem do resultado permanecem identificáveis após a navegação', () => {
  assert.match(catalog, /aria-labelledby="results-title" aria-describedby="discovery-active-filters results-period"/u);
  assert.match(catalog, /<h2 id="results-title" tabIndex=\{-1\}>\{resultsHeading\(result\.total\)\}<\/h2>/u);
  assert.match(catalog, /id="results-period" className=\{styles\.periodSummary\}/u);
  assert.match(catalog, /function resultsHeading\(total: number\): string/u);
  assert.match(catalogStyles, /\.resultsHeading h2:focus-visible/u);
});

test('estado vazio e limpeza de filtros deixam a próxima ação inequívoca', () => {
  assert.match(catalog, /Nenhum evento publicado corresponde à busca\./u);
  assert.match(catalog, /aria-label="Limpar filtros e ver o catálogo publicado"/u);
  assert.match(catalog, /hasActiveFilters && <Link className=\{styles\.clearLink\} href="\/eventos" aria-label="Limpar filtros e ver o catálogo publicado">Limpar filtros<\/Link>/u);
});

test('paginação preserva filtros e expõe o estado atual', () => {
  assert.match(catalog, /aria-label="Paginação dos eventos"/u);
  assert.match(catalog, /className=\{styles\.pageStatus\} aria-current="page"/u);
  assert.match(catalog, /Página \{result\.page\} de \{result\.totalPages\}/u);
  assert.match(catalogStyles, /\.pageStatus/u);
});

test('cards do tip evitam segundo tab stop redundante no título', () => {
  assert.match(catalog, /PublicEventCard/u);
  assert.match(card, /<article className=\{styles\.card\}>/u);
  assert.match(card, /<h3><Link className=\{styles\.titleLink\}/u);
  assert.equal((card.match(/<Link/g) || []).length, 1);
});

test('consulta, API e SEO do catálogo permanecem intactos', () => {
  assert.match(catalog, /async function discoverEvents\(/u);
  assert.match(catalog, /publicApiUrl\(`/u);
  assert.match(catalog, /export async function generateMetadata/u);
});
