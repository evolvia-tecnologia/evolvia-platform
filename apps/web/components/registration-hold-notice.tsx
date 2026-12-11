import styles from './registration-hold-notice.module.css';

export default function RegistrationHoldNotice({ minutes }: { minutes: number | undefined }) {
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes <= 0) return null;
  return <p className={styles.notice}>A vaga paga fica reservada por {minutes} minutos após enviar a ficha.</p>;
}
