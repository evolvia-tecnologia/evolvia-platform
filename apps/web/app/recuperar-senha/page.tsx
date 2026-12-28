'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import PublicSiteHeader from '../../components/public-site-header';
import { api } from '../../lib/api';
import { toPublicAuthError } from '../../lib/public-auth-error';
import styles from '../auth-layout.module.css';

const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export default function RecuperarSenhaPage() {
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');

  const erroDoCampo = (() => {
    const normalizado = email.trim();
    if (!normalizado) return 'Informe seu e-mail.';
    if (normalizado.length > EMAIL_MAX_LENGTH) return `O e-mail deve ter no máximo ${EMAIL_MAX_LENGTH} caracteres.`;
    if (!EMAIL_PATTERN.test(normalizado)) return 'Informe um e-mail válido, por exemplo nome@dominio.com.br.';
    return '';
  })();

  async function enviar(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (erroDoCampo) return;
    setErro('');
    setLoading(true);
    try {
      const resposta = await api<{ message: string }>('/auth/password-recovery', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      // A resposta e deliberadamente a mesma exista ou nao a conta: dizer qual
      // e-mail esta cadastrado entregaria a lista de usuarios a quem perguntasse.
      setAviso(resposta.message);
    } catch (reason) {
      setErro(toPublicAuthError(reason, 'Não foi possível enviar agora. Tente novamente em alguns minutos.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.page}>
      <PublicSiteHeader current="login" />
      <main className={styles.workspace}>
        <section className={styles.panel}>
          <div className={styles.card}>
            <div className={styles.cardHeader}>
              <p className={styles.eyebrow}>RECUPERAR ACESSO</p>
              <h1>Esqueceu sua senha?</h1>
              <p className={styles.help}>
                Informe o e-mail da sua conta. Se houver cadastro, enviaremos um link para você criar uma senha nova.
              </p>
            </div>

            {aviso ? (
              <div className={styles.status} role="status">
                <p>{aviso}</p>
                <p className={styles.help}>
                  O link vale por tempo limitado e só pode ser usado uma vez. Não recebeu? Confira a caixa de spam
                  antes de pedir outro.
                </p>
                <p className={styles.accountPrompt}><Link href="/login">Voltar para entrar</Link></p>
              </div>
            ) : (
              <form className={styles.form} onSubmit={enviar} noValidate>
                {erro && <div className={styles.alert} role="alert">{erro}</div>}
                <div className={styles.field}>
                  <label htmlFor="email">E-mail da conta</label>
                  <input
                    className={styles.input}
                    id="email"
                    name="email"
                    type="email"
                    required
                    maxLength={EMAIL_MAX_LENGTH}
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="email"
                    placeholder="seu@email.com.br"
                    value={email}
                    aria-invalid={touched && Boolean(erroDoCampo)}
                    aria-describedby={touched && erroDoCampo ? 'recuperar-email-error' : undefined}
                    onChange={(event) => setEmail(event.target.value)}
                    onBlur={() => setTouched(true)}
                  />
                  {touched && erroDoCampo && (
                    <span className={styles.errorText} id="recuperar-email-error">{erroDoCampo}</span>
                  )}
                </div>

                <button className={styles.primaryButton} type="submit" disabled={loading} aria-disabled={loading}>
                  {loading ? 'Enviando...' : 'Enviar link de recuperação'}
                </button>

                <p className={styles.accountPrompt}>Lembrou a senha? <Link href="/login">Entrar</Link></p>
              </form>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
