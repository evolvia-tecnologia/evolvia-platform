export type LegalProfileKind = 'PERSON' | 'COMPANY';

export type LegalProfile = {
  kind: LegalProfileKind; legalName: string; tradeName: string | null; taxId: string;
  contactEmail: string; postalCode: string; street: string; number: string;
  complement: string | null; district: string; city: string; state: string;
  asaasWalletId: string | null;
};

export const EMPTY_LEGAL_PROFILE: LegalProfile = {
  kind: 'COMPANY', legalName: '', tradeName: '', taxId: '', contactEmail: '',
  postalCode: '', street: '', number: '', complement: '', district: '', city: '', state: '',
  asaasWalletId: '',
};

/**
 * Mantém apenas os campos editáveis. A API devolve também metadados do registro
 * e recusa o salvamento quando eles voltam no corpo da requisição.
 */
export function editableLegalProfile(profile: LegalProfile): LegalProfile {
  const fields = Object.keys(EMPTY_LEGAL_PROFILE) as Array<keyof LegalProfile>;
  return Object.fromEntries(fields.map((field) => [field, profile[field] ?? ''])) as LegalProfile;
}

export function legalProfilePayload(profile: LegalProfile, expectedRevision: number) {
  return { ...editableLegalProfile(profile), expectedRevision };
}
