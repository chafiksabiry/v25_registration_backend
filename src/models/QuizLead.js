import mongoose from 'mongoose';

/**
 * Personne passée par le quiz public NOMAD / EXPAT (/nomad/quiz). Une ligne par adresse.
 * `consent` : case « bons plans et conseils par e-mail », jamais cochée d'avance. Sans accord, seul l'e-mail du résultat part.
 */
const quizLeadSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
  lang: { type: String, enum: ['fr', 'en', 'es', 'ar'], default: 'en' },
  offer: { type: String, enum: ['nomad', 'expat', null], default: null },
  number: { type: String, enum: ['FR', 'GB', 'US', 'CA', null], default: null },
  consent: { type: Boolean, default: false },
  consentAt: { type: Date, default: null },
  consentSource: { type: String, default: null },
  unsubscribedAt: { type: Date, default: null },
  utm: { type: Object, default: null },
  startedAt: { type: Date, required: true },
  completedAt: { type: Date, default: null },
  result: {
    sentCount: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: null },
  },
  relance: {
    step: { type: Number, default: 0 },
    dryRunStep: { type: Number, default: 0 },
    from: { type: Date, default: null },
    lastSentAt: { type: Date, default: null },
    lockUntil: { type: Date, default: null },
    stoppedAt: { type: Date, default: null },
    stopReason: { type: String, default: null },
  },
}, { collection: 'quizleads' });

quizLeadSchema.index({ consent: 1, 'relance.stoppedAt': 1, 'relance.step': 1, 'relance.from': 1 });

export default mongoose.models.QuizLead || mongoose.model('QuizLead', quizLeadSchema);
