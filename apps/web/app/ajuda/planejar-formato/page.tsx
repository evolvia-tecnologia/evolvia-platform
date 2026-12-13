import type { Metadata } from 'next';

import FormatPlanner from './format-planner';

export const metadata: Metadata = {
  title: 'Planejar formato e capacidade — orientação local',
  description: 'Compare perfil, formato e faixa de público antes de entrar no Wizard. O resultado é uma lista local de preparações essenciais, sem salvar nem publicar.',
  robots: { index: false, follow: false },
};

export default function PublicFormatPlannerPage() {
  return <FormatPlanner />;
}
