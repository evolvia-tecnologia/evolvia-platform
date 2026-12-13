import type { Metadata } from 'next';

import SpeakersPlanner from './speakers-planner';

export const metadata: Metadata = {
  title: 'Planejar palestrantes — orientação local',
  description: 'Antecipe formato, origem do conteúdo, perfil público, materiais, autorização, acessibilidade e simultaneidade antes de configurar o evento. O resultado é local, sem convidar, cadastrar, agendar, publicar ou enviar conteúdo.',
  robots: { index: false, follow: false },
};

export default function PublicSpeakersPlannerPage() {
  return <SpeakersPlanner />;
}
