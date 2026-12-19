'use client';

import Link from 'next/link';
import { FormEvent, Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import PublicSiteHeader from '../../components/public-site-header';
import { api } from '../../lib/api';
import { toPublicAuthError } from '../../lib/public-auth-error';
import { PASSWORD_MIN_LENGTH, getPasswordChecks } from '../../lib/password-policy';
import styles from '../auth-layout.module.css';

// Teto bruto do campo, nao a regra: o limite real sao 72 bytes UTF-8, conferido
// em getPasswordChecks junto com os outros quatro requisitos.
const SENHA_MAX_LENGTH = 256;

function RedefinirSenhaForm() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const [senha, setSenha] = useState('');
  const [confirmacao, setConfirmacao] = useState('');
  const [mostrar, setMostrar] = useState(false);
  const [touched, setTouched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [erro, setErro] = useState('');

  // A tela validava so o comprimento enquanto o servidor exigia cinco coisas
  // (password-policy.ts). Dez minusculas com um digito passavam aqui e eram
  // recusadas la, e o limite anunciado de 256 caracteres contradizia os 72
  // bytes do bcrypt: a pessoa gastava a tentativa de um link de uso unico para
  // descobrir a regra.
  const requisitos = useMemo(() => getPasswordChecks(senha), [senha]);
  const requisitosAtendidos = requisitos.filter((item) => item.complete).length;
  const erroDaSenha = (() => {
    if (!senha) return 'Informe a nova senha.';
    if (requisitosAtendidos < requisitos.length) return 'A senha ainda não atende a todos os requisitos de segurança.';
    return '';
  })();
  const erroDaConfirmacao = (() => {
    if (!confirmacao) return 'Repita a nova senha.';
    if (confirmacao !== senha) return 'As senhas não conferem.';
    return '';
  })();

  // Sem token na URL nao ha o que redefinir. Dizer isso de cara evita que a
  // pessoa digite uma senha nova para so depois descobrir que o link veio torto.
  if (!token) {
    return (
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <p className={styles.eyebrow}>REDEFINIR SENHA</p>
          <h1>Link incompleto</h1>
          <p className={styles.help}>
            Abra o link exatamente como ele chegou no e-mail. Se ele foi cortado pelo programa de e-mail, peça outro.
          </p>
        </div>
        <p className={styles.accountPrompt}><Link href="/recuperar-senha">Pedir um novo link</Link></p>
      </div>
    );
  }

  async function enviar(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (erroDaSenha || erroDaConfirmacao) return;
    setErro('');
    setLoading(true);
    try {
      await api<{ message: string }>('/auth/password-reset', {
        method: 'POST',
        body: JSON.stringify({ token, newPassword: senha }),
      });
      router.push('/login?senha-redefinida=1');
    } catch (reason) {
      setErro(toPublicAuthError(reason, 'Não foi possível redefinir a senha. Peça um novo link.'));
      setLoading(false);
    }
  }

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <p className={styles.eyebrow}>REDEFINIR SENHA</p>
        <h1>Crie uma senha nova</h1>
        <p className={styles.help}>Este link só funciona uma vez. Depois de salvar, use a senha nova para entrar.</p>
      </div>

      <form className={styles.form} onSubmit={enviar} noValidate>
        {erro && <div className={styles.alert} role="alert">{erro}</div>}

        <div className={styles.field}>
          <label htmlFor="senha">Nova senha</label>
          <div className={styles.inputWrap}>
            <input
              className={styles.input}
              id="senha"
              name="senha"
              type={mostrar ? 'text' : 'password'}
              required
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={SENHA_MAX_LENGTH}
              autoComplete="new-password"
              placeholder="Crie uma senha forte"
              value={senha}
              aria-invalid={touched && Boolean(erroDaSenha)}
              aria-describedby={touched && erroDaSenha ? 'redefinir-senha-error' : undefined}
              onChange={(event) => setSenha(event.target.value)}
              onBlur={() => setTouched(true)}
            />
            <button
              className={styles.togglePassword}
              type="button"
              aria-label={mostrar ? 'Ocultar senha' : 'Mostrar senha'}
              aria-pressed={mostrar}
              onClick={() => setMostrar((atual) => !atual)}
            >
              <span aria-hidden="true">{mostrar ? '◉' : '◎'}</span>
            </button>
          </div>
          {touched && erroDaSenha && (
            <span className={styles.errorText} id="redefinir-senha-error">{erroDaSenha}</span>
          )}
        </div>

        <div className={styles.passwordGuidance}>
          <span className={styles.passwordProgress} id="redefinir-password-progress" aria-live="polite">
            Segurança da senha: {requisitosAtendidos} de {requisitos.length} requisitos atendidos.
          </span>
          <ul className={styles.requirements} id="redefinir-password-requirements">
            {requisitos.map((item) => (
              <li className={item.complete ? styles.requirementDone : undefined} key={item.label}>
                <span className={styles.requirementMark} aria-hidden="true">{item.complete ? '✓' : '○'}</span>
                <span>{item.label}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className={styles.field}>
          <label htmlFor="confirmacao">Repita a nova senha</label>
          <input
            className={styles.input}
            id="confirmacao"
            name="confirmacao"
            type={mostrar ? 'text' : 'password'}
            required
            maxLength={SENHA_MAX_LENGTH}
            autoComplete="new-password"
            placeholder="Digite de novo"
            value={confirmacao}
            aria-invalid={Boolean(erroDaConfirmacao)}
            aria-describedby={erroDaConfirmacao ? 'redefinir-confirmacao-error' : undefined}
            onChange={(event) => setConfirmacao(event.target.value)}
          />
          {erroDaConfirmacao && (
            <span className={styles.errorText} id="redefinir-confirmacao-error">{erroDaConfirmacao}</span>
          )}
        </div>

        <button className={styles.primaryButton} type="submit" disabled={loading} aria-disabled={loading}>
          {loading ? 'Salvando...' : 'Salvar nova senha'}
        </button>

        <p className={styles.accountPrompt}>Link expirado? <Link href="/recuperar-senha">Pedir outro</Link></p>
      </form>
    </div>
  );
}

export default function RedefinirSenhaPage() {
  return (
    <div className={styles.page}>
      <PublicSiteHeader current="login" />
      <main className={styles.workspace}>
        <section className={styles.panel}>
          <Suspense fallback={<div className={styles.card}><p className={styles.help}>Carregando…</p></div>}>
            <RedefinirSenhaForm />
          </Suspense>
        </section>
      </main>
    </div>
  );
}
