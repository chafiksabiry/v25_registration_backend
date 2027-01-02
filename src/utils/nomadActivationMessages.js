import { escapeHtml, HARX_LOGO_SRC } from './harxMessages.js';

/** E-mails du compte NOMAD / EXPAT ouvert avec un e-mail seul : code de confirmation et lien de reprise. Écrits dans chaque langue. */
const T = {
  fr: {
    code: ['Votre code HARX', 'Confirmez votre e-mail', 'Saisissez ce code sur la page HARX :', 'Il est valable 10 minutes. Ne le donnez à personne.'],
    resume: ['Reprenez votre inscription HARX', 'Reprenez là où vous vous êtes arrêté', 'Votre compte est déjà ouvert avec cet e-mail. Ce bouton vous y ramène :', 'Le lien est valable 7 jours. Si vous n’avez rien demandé, ignorez cet e-mail.', 'Reprendre'],
    sms: (c) => `HARX : votre code est ${c}. Valable 10 minutes.`,
  },
  en: {
    code: ['Your HARX code', 'Confirm your email', 'Enter this code on the HARX page:', 'It’s valid for 10 minutes. Don’t share it with anyone.'],
    resume: ['Pick up where you left off with HARX', 'Pick up where you left off', 'You already have an account open with this email. This button takes you back to it:', 'The link is valid for 7 days. If you didn’t ask for this, you can ignore this email.', 'Continue'],
    sms: (c) => `HARX: your code is ${c}. Valid for 10 minutes.`,
  },
  es: {
    code: ['Su código HARX', 'Confirme su correo', 'Escriba este código en la página de HARX:', 'Es válido durante 10 minutos. No lo comparta con nadie.'],
    resume: ['Continúe su registro en HARX', 'Siga donde lo dejó', 'Ya tiene una cuenta abierta con este correo. Este botón le lleva a ella:', 'El enlace es válido durante 7 días. Si no lo ha solicitado, ignore este correo.', 'Continuar'],
    sms: (c) => `HARX: su codigo es ${c}. Valido 10 minutos.`,
  },
  ar: {
    code: ['رمز HARX الخاص بك', 'أكّد بريدك الإلكتروني', 'أدخل هذا الرمز في صفحة HARX:', 'الرمز صالح لمدة 10 دقائق. لا تشاركه مع أحد.'],
    resume: ['تابع تسجيلك في HARX', 'تابع من حيث توقفت', 'لديك حساب مفتوح بهذا البريد. يعيدك هذا الزر إليه:', 'الرابط صالح لمدة 7 أيام. إن لم تطلب ذلك، فتجاهل هذه الرسالة.', 'متابعة'],
    sms: (c) => `HARX: رمزك هو ${c}. صالح لمدة 10 دقائق.`,
  },
};
const pick = (lang) => (Object.hasOwn(T, lang) ? lang : 'en');

export function nomadActivationEmail(kind, lang, { code = '', url = '' } = {}) {
  const L = pick(lang);
  const [subject, title, intro, note, cta] = T[L][kind];
  const p = 'margin:0 0 14px;font-size:16px;line-height:1.5;color:#334155';
  const main = kind === 'code'
    ? `<p dir="ltr" style="margin:0 0 18px;font-size:34px;font-weight:800;letter-spacing:.2em;color:#0f172a;text-align:center">${escapeHtml(code)}</p>`
    : `<p style="margin:0 0 18px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#E6188D;color:#fff;text-decoration:none;font-size:17px;font-weight:700;padding:14px 24px;border-radius:12px">${escapeHtml(cta)}</a></p>`;
  return {
    subject,
    text: [title, '', intro, kind === 'code' ? code : url, '', note, '', 'HARX'].join('\n'),
    html: `<div dir="${L === 'ar' ? 'rtl' : 'ltr'}" lang="${L}" style="background:#f4f5f9;padding:24px 12px;font-family:Arial,Helvetica,sans-serif"><div style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px">`
      + `<img src="${HARX_LOGO_SRC}" alt="HARX" height="34" style="display:block;height:34px;margin:0 0 20px"><h1 style="margin:0 0 14px;font-size:24px;line-height:1.25;color:#0f172a">${escapeHtml(title)}</h1>`
      + `<p style="${p}">${escapeHtml(intro)}</p>${main}<p style="${p};font-size:14px;margin-bottom:0">${escapeHtml(note)}</p></div></div>`,
  };
}
export const nomadSms = (code, lang) => T[pick(lang)].sms(code);
