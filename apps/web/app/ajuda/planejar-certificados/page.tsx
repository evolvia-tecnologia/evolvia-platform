import type { Metadata } from 'next';

import CertificatesPlanner from './certificates-planner';

export const metadata: Metadata = {
  title: 'Planejar certificados — orientação local',
  description: 'Prepare decisões preliminares sobre certificados antes de configurar o evento. O resultado é local, sem emitir documento, comprovar participação, validar presença ou alterar o evento.',
  robots: { index: false, follow: false },
};

export default function PublicCertificatesPlannerPage() {
  return <CertificatesPlanner />;
}
