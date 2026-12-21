/** What the emergency sheet shows for one person: enough for someone helping them. */
export interface MedicalId {
  /** Null for the account holder. */
  id: string | null;
  name: string;
  dob: string | null;
  bloodGroup: string | null;
  allergies: string[];
  conditions: string[];
  medicines: string[];
}

export interface EmergencyCard {
  people: MedicalId[];
  contact: { name: string; phone: string } | null;
}
