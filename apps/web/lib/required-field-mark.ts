// Marcador de campo obrigatorio da ficha de inscricao, num lugar so.
//
// Devolve sufixo em vez de concatenar no rotulo de proposito: o rotulo precisa
// seguir sendo o primeiro filho do <label>, que e como
// registration-entry-interaction.test.mjs localiza cada campo. Juntar os dois
// numa string quebra aquele teste — e quebrou, no primeiro CI da #826.
//
// Nasceu dentro de public-registration-form.tsx, na #826, e so aquele
// componente foi corrigido. As outras telas que montam a mesma ficha seguiram
// entregando rotulo cru com input required: a inscricao em grupo, que e
// publica; o posto de credenciamento; e a edicao pelo proprio participante.
// Fica aqui para que a proxima tela que montar a ficha nao precise
// redescobrir isto.
export function sufixoObrigatorio(required: boolean) {
  return required ? ' *' : '';
}
