export interface TransferData {
  studentId: string;
  dateOfExit: string;
  destinationSchool: string;
  uliNumber: string;
  reason: string;
  feeBalance: number;
  isFeeCleared: boolean;
  coCurricularActivities: string;
  headteacherRemarks: string;
  executedBy: string;
  executedAt: string;
  certificateNumber: string;
}

export interface StudentTransferInfo {
  id: string;
  name: string;
  /** Legacy ULI/UPI pre-fill source — NOT the assessment number. */
  assessment: string;
  /** Admission number (admissionNo / admNo / admission_number variants). */
  admNo?: string;
  admissionNo?: string;
  admissionNumber?: string;
  admission_number?: string;
  /**
   * ASSESSMENT/BIRTH CERT NO. column value from the learners directory.
   * Carried through so the transfer workflow can resolve it dynamically
   * for any selected learner. Never the admission number or learner id.
   */
  assessmentNumber?: string;
  assessmentNo?: string;
  assessment_number?: string;
  assessment_no?: string;
  assessmentBirthCertNo?: string;
  assessment_birth_cert_no?: string;
  birthCertNo?: string;
  birth_cert_no?: string;
  birthCertificateNo?: string;
  birth_certificate_no?: string;
  /** Unique Learner Identifier (ULI / UPI / NEMIS number) if already recorded. */
  uliNumber?: string;
  grade: string;
  stream: string;
  gender: string;
  dob: string;
  guardian: string;
  phone: string;
  email: string;
  health: string;
  needs: string;
  feeBalance: number;
  status: 'Active' | 'Transferred' | 'Graduated' | 'Suspended';
  dateOfAdmission: string;
  coCurricularActivities: string;
  examType: string; // Add examType to match MarksService requirements
}
