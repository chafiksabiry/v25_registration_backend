/** E-mails du quiz NOMAD / EXPAT : résultat (demandé par la personne) et deux relances (avec son accord seulement). Aucun prix. */
import { escapeHtml, publicApiBase, HARX_LOGO_SRC } from './harxMessages.js';
import { NOMAD_WORDMARK_SRC } from './nomadAppMessages.js';

const POINTS = {
  fr: {
    nomad: ['Un numéro privé qui vous suit partout, en Wi-Fi ou en data.', '15 minutes d’appels reçus incluses chaque mois, puis vous payez à l’usage.', 'Messages d’accueil, renvoi d’appels et résumés de vos messages par l’IA.'],
    expat: ['Vos SMS arrivent, même à l’étranger : banque, impôts, colis.', '60 minutes d’appels émis et reçus incluses chaque mois.', 'Messages d’accueil, renvoi d’appels et résumés de vos messages par l’IA.'],
  },
  en: {
    nomad: ['A private number that follows you everywhere, over Wi-Fi or data.', '15 minutes of incoming calls included every month, then pay as you go.', 'Custom greeting, call forwarding and AI summaries of your messages.'],
    expat: ['Your texts come through, even abroad: bank, taxes, parcels.', '60 minutes of calls, made and received, included every month.', 'Custom greeting, call forwarding and AI summaries of your messages.'],
  },
  es: {
    nomad: ['Un número privado que te sigue a todas partes, por wifi o datos.', '15 minutos de llamadas recibidas incluidos cada mes, y luego pagas lo que usas.', 'Mensaje de bienvenida, desvío de llamadas y resumen de tus mensajes con IA.'],
    expat: ['Tus SMS llegan, incluso en el extranjero: banco, impuestos, paquetes.', '60 minutos de llamadas emitidas y recibidas incluidos cada mes.', 'Mensaje de bienvenida, desvío de llamadas y resumen de tus mensajes con IA.'],
  },
  ar: {
    nomad: ['رقم خاص يرافقك أينما كنت، عبر الواي فاي أو البيانات.', '15 دقيقة من المكالمات الواردة مشمولة كل شهر، ثم تدفع حسب الاستخدام.', 'رسالة ترحيب وتحويل المكالمات وتلخيص رسائلك بالذكاء الاصطناعي.'],
    expat: ['تصلك رسائلك حتى في الخارج: البنك، الضرائب، الطرود.', '60 دقيقة من المكالمات الصادرة والواردة مشمولة كل شهر.', 'رسالة ترحيب وتحويل المكالمات وتلخيص رسائلك بالذكاء الاصطناعي.'],
  },
};

const TEXTS = {
  fr: {
    result: { s: 'Votre résultat : la formule faite pour vous', h: 'Votre formule idéale', p: 'D’après vos réponses, voici celle qui vous va le mieux :', c: 'Découvrir ma formule' },
    r1: { s: 'Et si votre client vous appelait maintenant ?', h: 'Votre formule vous attend', p: 'Un numéro dans une appli, et vous répondez de n’importe quel pays, en Wi-Fi ou en data.', c: 'Voir ma formule' },
    r2: { s: 'Un numéro qui vous suit partout', h: 'Restez joignable, même à 3 000 km', p: 'C’est notre dernier message. Votre formule est toujours là si vous en avez besoin.', c: 'Voir ma formule' },
    q1: { s: 'Plus que quelques questions', h: 'Votre test n’est pas terminé', p: 'Encore quelques réponses et vous saurez quelle formule vous rend joignable partout.', c: 'Terminer le test' },
    why: 'Vous recevez cet e-mail car vous avez demandé votre résultat au test HARX.', whyC: 'Vous recevez cet e-mail car vous avez accepté de recevoir les conseils et offres de HARX.', u: 'Se désabonner',
  },
  en: {
    result: { s: 'Your result: the plan made for you', h: 'Your perfect plan', p: 'Based on your answers, this one fits you best:', c: 'See my plan' },
    r1: { s: 'What if a client called you right now?', h: 'Your plan is waiting', p: 'One number in an app, and you pick up from any country, over Wi-Fi or data.', c: 'See my plan' },
    r2: { s: 'A number that follows you everywhere', h: 'Stay reachable, even 3,000 miles away', p: 'This is our last message. Your plan is still here if you need it.', c: 'See my plan' },
    q1: { s: 'Just a few questions left', h: 'You haven’t finished your test', p: 'A few more answers and you’ll know which plan keeps you reachable everywhere.', c: 'Finish the test' },
    why: 'You are receiving this e-mail because you asked for your HARX test result.', whyC: 'You are receiving this e-mail because you agreed to receive HARX tips and offers.', u: 'Unsubscribe',
  },
  es: {
    result: { s: 'Tu resultado: la tarifa hecha para ti', h: 'Tu tarifa ideal', p: 'Según tus respuestas, esta es la que mejor te va:', c: 'Descubrir mi tarifa' },
    r1: { s: '¿Y si un cliente te llamara ahora mismo?', h: 'Tu tarifa te espera', p: 'Un número en una app y contestas desde cualquier país, por wifi o datos.', c: 'Ver mi tarifa' },
    r2: { s: 'Un número que te sigue a todas partes', h: 'Sigue localizable, incluso a 3000 km', p: 'Este es nuestro último mensaje. Tu tarifa sigue aquí si la necesitas.', c: 'Ver mi tarifa' },
    q1: { s: 'Solo te quedan unas preguntas', h: 'No has terminado el test', p: 'Unas respuestas más y sabrás qué tarifa te mantiene localizable en todas partes.', c: 'Terminar el test' },
    why: 'Recibes este correo porque pediste tu resultado del test de HARX.', whyC: 'Recibes este correo porque aceptaste recibir consejos y ofertas de HARX.', u: 'Darse de baja',
  },
  ar: {
    result: { s: 'نتيجتك: الباقة المناسبة لك', h: 'باقتك المثالية', p: 'بناءً على إجاباتك، هذه هي الأنسب لك:', c: 'اكتشف باقتي' },
    r1: { s: 'ماذا لو اتصل بك عميلك الآن؟', h: 'باقتك في انتظارك', p: 'رقم داخل تطبيق، وتردّ من أي بلد عبر الواي فاي أو البيانات.', c: 'عرض باقتي' },
    r2: { s: 'رقم يرافقك في كل مكان', h: 'ابقَ متاحًا حتى على بُعد 3000 كم', p: 'هذه رسالتنا الأخيرة. باقتك ما زالت هنا إن احتجت إليها.', c: 'عرض باقتي' },
    q1: { s: 'بقيت بضعة أسئلة فقط', h: 'لم تُكمل اختبارك بعد', p: 'بضع إجابات أخرى وستعرف أيّ باقة تُبقيك متاحًا في كل مكان.', c: 'إكمال الاختبار' },
    why: 'تتلقى هذه الرسالة لأنك طلبت نتيجة اختبار HARX.', whyC: 'تتلقى هذه الرسالة لأنك وافقت على تلقي نصائح وعروض HARX.', u: 'إلغاء الاشتراك',
  },
};

const wordmark = (offer) => (offer === 'expat'
  ? `<img src="${publicApiBase()}/email/expat-wordmark.png" width="206" height="24" alt="EXPAT" style="display:block;width:206px;height:24px;border:0;" />`
  : `<img src="${NOMAD_WORDMARK_SRC}" width="222" height="24" alt="NOMAD" style="display:block;width:222px;height:24px;border:0;" />`);

/** @param {{ kind: 'result'|'relance1'|'relance2', lang: string, offer: string|null, url: string, unsubscribeUrl?: string|null }} p */
export function quizEmail({ kind, lang, offer, url, unsubscribeUrl = null }) {
  const L = TEXTS[lang] ? lang : 'en';
  const T = TEXTS[L];
  const m = kind === 'result' ? T.result : kind === 'relance1' ? (offer ? T.r1 : T.q1) : (offer ? T.r2 : { ...T.r2, c: T.q1.c });
  const points = offer ? POINTS[L][offer] : [];
  const rtl = L === 'ar';
  const align = rtl ? 'right' : 'left';
  const why = kind === 'result' ? T.why : T.whyC;
  const e = escapeHtml;
  const html = `<!DOCTYPE html>
<html lang="${L}" dir="${rtl ? 'rtl' : 'ltr'}">
  <body style="margin:0;padding:0;background-color:#e9ecf3;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#e9ecf3" style="background-color:#e9ecf3;padding:24px 12px;">
      <tr><td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" bgcolor="#ffffff" dir="${rtl ? 'rtl' : 'ltr'}" style="max-width:560px;width:100%;background-color:#ffffff;border-radius:14px;overflow:hidden;">
          <tr><td align="center" bgcolor="#050914" style="background-color:#050914;padding:0;line-height:0;font-size:0;"><img src="${HARX_LOGO_SRC}" width="560" alt="HARX" style="display:block;width:100%;max-width:560px;height:auto;border:0;" /></td></tr>
          <tr><td align="${align}" style="padding:24px;font-family:Inter,Segoe UI,Arial,sans-serif;font-size:16px;line-height:1.6;color:#0b1020;text-align:${align};">
            <h2 style="margin:0 0 10px;font-size:22px;line-height:1.3;color:#0b1020;">${e(m.h)}</h2>
            <p style="margin:0 0 16px;">${e(m.p)}</p>
            ${offer ? wordmark(offer) : ''}
            ${points.length ? `<ul style="margin:14px 0;padding-${align}:18px;">${points.map((x) => `<li style="margin:0 0 6px;">${e(x)}</li>`).join('')}</ul>` : ''}
            <p style="margin:18px 0 4px;"><a href="${e(url)}" style="display:inline-block;padding:14px 28px;border-radius:999px;color:#ffffff;font-weight:800;text-decoration:none;background-color:#E6188D;background-image:linear-gradient(90deg,#F7941E,#E6188D 55%,#ED1C24);">${e(m.c)}</a></p>
          </td></tr>
          <tr><td align="${align}" style="padding:14px 24px 20px;font-family:Inter,Segoe UI,Arial,sans-serif;font-size:13px;line-height:1.5;color:#5b6480;border-top:1px solid #eef0f5;text-align:${align};">${e(why)}${unsubscribeUrl ? ` <a href="${e(unsubscribeUrl)}" style="color:#5b6480;text-decoration:underline;">${e(T.u)}</a>` : ''}</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
  const text = [m.h, '', m.p, ...points.map((x) => `- ${x}`), '', `${m.c} : ${url}`, '', why, ...(unsubscribeUrl ? [`${T.u} : ${unsubscribeUrl}`] : [])].join('\n');
  return { subject: m.s, html, text };
}
