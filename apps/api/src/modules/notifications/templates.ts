/**
 * Plain functions, not a heavy i18n dependency — kept separate from
 * delivery/adapter logic so wording changes never touch channel code (see
 * the Phase 1 plan's NotificationsModule notes).
 */
export type TemplateKey =
  | 'appointment_booked'
  | 'appointment_requested'
  | 'appointment_request_declined'
  | 'appointment_rescheduled'
  | 'appointment_cancelled_by_patient'
  | 'appointment_cancelled_by_clinic'
  | 'appointment_reminder_24h'
  | 'appointment_reminder_2h'
  | 'patient_checked_in'
  | 'appointment_no_show'
  | 'appointment_delayed'
  | 'waitlist_slot_available'
  | 'staff_invited'
  | 'prescription_awaiting_cosign'
  | 'visit_token';

type TemplateFn = (payload: Record<string, string>) => string;

/** English, Urdu script, and Roman Urdu (Urdu in Latin letters). */
export const NOTIFICATION_LOCALES = ['en', 'ur', 'ur-Latn'] as const;
export type NotificationLocale = (typeof NOTIFICATION_LOCALES)[number];

/**
 * Anything that isn't a supported locale code becomes English. Matters for
 * practitioners: their notification language comes from the free-text
 * "languages spoken" field ("English", "Urdu", ...), which used to be cast
 * straight to a locale and crash renderTemplate on templates["English"].
 */
export function toNotificationLocale(
  value: string | null | undefined,
): NotificationLocale {
  const v = (value ?? '').trim();
  if ((NOTIFICATION_LOCALES as readonly string[]).includes(v)) {
    return v as NotificationLocale;
  }
  if (/^urdu$/i.test(v)) return 'ur';
  return 'en';
}

const STAFF_ROLE_LABELS: Record<NotificationLocale, Record<string, string>> = {
  en: {
    doctor: 'Doctor',
    junior_doctor: 'Junior Doctor',
    nurse: 'Nurse',
    receptionist: 'Receptionist',
    billing: 'Billing staff member',
  },
  ur: {
    doctor: 'ڈاکٹر',
    junior_doctor: 'جونیئر ڈاکٹر',
    nurse: 'نرس',
    receptionist: 'ریسیپشنسٹ',
    billing: 'بلنگ اسٹاف',
  },
  'ur-Latn': {
    doctor: 'Doctor',
    junior_doctor: 'Junior Doctor',
    nurse: 'Nurse',
    receptionist: 'Receptionist',
    billing: 'Billing staff',
  },
};

const templates: Record<TemplateKey, Record<NotificationLocale, TemplateFn>> = {
  appointment_booked: {
    en: (p) =>
      `Your appointment with ${p.practitionerName} at ${p.clinicName} is confirmed for ${p.when}.`,
    ur: (p) =>
      `${p.practitionerName} کے ساتھ ${p.clinicName} میں آپ کی اپائنٹمنٹ ${p.when} کے لیے کنفرم ہو گئی ہے۔`,
    'ur-Latn': (p) =>
      `${p.practitionerName} ke saath ${p.clinicName} mein aap ki appointment ${p.when} ke liye confirm ho gayi hai.`,
  },
  appointment_requested: {
    en: (p) =>
      `Your request for ${p.when} with ${p.practitionerName} at ${p.clinicName} has been sent. We'll let you know as soon as the clinic confirms it.`,
    ur: (p) =>
      `${p.clinicName} میں ${p.practitionerName} کے ساتھ ${p.when} کی آپ کی درخواست بھیج دی گئی ہے۔ کلینک کی تصدیق ہوتے ہی ہم آپ کو بتا دیں گے۔`,
    'ur-Latn': (p) =>
      `${p.clinicName} mein ${p.practitionerName} ke saath ${p.when} ki aap ki darkhwast bhej di gayi hai. Clinic ke confirm karte hi hum aap ko bata denge.`,
  },
  appointment_request_declined: {
    en: (p) =>
      `${p.clinicName} couldn't confirm your request for ${p.when} with ${p.practitionerName}.${p.reason ? ` ${p.reason}` : ''} Please choose another time.`,
    ur: (p) =>
      `${p.clinicName} ${p.practitionerName} کے ساتھ ${p.when} کی آپ کی درخواست کنفرم نہیں کر سکا۔${p.reason ? ` ${p.reason}` : ''} براہ کرم کوئی اور وقت منتخب کریں۔`,
    'ur-Latn': (p) =>
      `${p.clinicName} ${p.practitionerName} ke saath ${p.when} ki aap ki darkhwast confirm nahin kar saka.${p.reason ? ` ${p.reason}` : ''} Baraye meharbani koi aur waqt chunein.`,
  },
  appointment_rescheduled: {
    en: (p) =>
      `Your appointment with ${p.practitionerName} has been moved to ${p.when}.`,
    ur: (p) =>
      `${p.practitionerName} کے ساتھ آپ کی اپائنٹمنٹ ${p.when} پر منتقل کر دی گئی ہے۔`,
    'ur-Latn': (p) =>
      `${p.practitionerName} ke saath aap ki appointment ab ${p.when} par hai.`,
  },
  appointment_cancelled_by_patient: {
    en: (p) =>
      `Your appointment with ${p.practitionerName} on ${p.when} has been cancelled.`,
    ur: (p) =>
      `${p.practitionerName} کے ساتھ ${p.when} کی آپ کی اپائنٹمنٹ منسوخ کر دی گئی ہے۔`,
    'ur-Latn': (p) =>
      `${p.practitionerName} ke saath ${p.when} ki aap ki appointment cancel kar di gayi hai.`,
  },
  appointment_cancelled_by_clinic: {
    en: (p) =>
      `${p.clinicName} has cancelled your appointment on ${p.when}. Please rebook at your convenience.`,
    ur: (p) =>
      `${p.clinicName} نے ${p.when} کی آپ کی اپائنٹمنٹ منسوخ کر دی ہے۔ براہ کرم دوبارہ بک کریں۔`,
    'ur-Latn': (p) =>
      `${p.clinicName} ne ${p.when} ki aap ki appointment cancel kar di hai. Apni suhoolat se dobara book karein.`,
  },
  appointment_reminder_24h: {
    en: (p) =>
      `Reminder: you have an appointment with ${p.practitionerName} tomorrow at ${p.when}.`,
    ur: (p) =>
      `یاد دہانی: کل ${p.when} پر ${p.practitionerName} کے ساتھ آپ کی اپائنٹمنٹ ہے۔`,
    'ur-Latn': (p) =>
      `Yaad dihani: kal ${p.when} par ${p.practitionerName} ke saath aap ki appointment hai.`,
  },
  appointment_reminder_2h: {
    en: (p) =>
      `Reminder: your appointment with ${p.practitionerName} is at ${p.when}, coming up soon.`,
    ur: (p) =>
      `یاد دہانی: ${p.practitionerName} کے ساتھ آپ کی اپائنٹمنٹ ${p.when} پر ہے، جلد شروع ہونے والی ہے۔`,
    'ur-Latn': (p) =>
      `Yaad dihani: ${p.practitionerName} ke saath aap ki appointment ${p.when} par hai, thori der mein shuru hogi.`,
  },
  patient_checked_in: {
    en: (p) => `${p.patientName} has checked in and is waiting.`,
    ur: (p) => `${p.patientName} چیک ان کر چکے ہیں اور انتظار میں ہیں۔`,
    'ur-Latn': (p) =>
      `${p.patientName} check in kar chuke hain aur intezar kar rahe hain.`,
  },
  appointment_delayed: {
    en: (p) =>
      `${p.practitionerName} at ${p.clinicName} is running about ${p.minutes} minutes late today. Your ${p.time} appointment will start later than planned. Sorry for the wait.`,
    ur: (p) =>
      `${p.clinicName} میں ${p.practitionerName} آج تقریباً ${p.minutes} منٹ تاخیر سے ہیں۔ آپ کی ${p.time} کی اپائنٹمنٹ مقررہ وقت سے کچھ دیر بعد شروع ہوگی۔ انتظار کے لیے معذرت۔`,
    'ur-Latn': (p) =>
      `${p.clinicName} mein ${p.practitionerName} aaj taqreeban ${p.minutes} minute late hain. Aap ki ${p.time} ki appointment thori der baad shuru hogi. Intezar ke liye maazrat.`,
  },
  appointment_no_show: {
    en: (p) =>
      `Sorry we missed you at ${p.clinicName} (${p.practitionerName}, ${p.when}). Still need to be seen? Book again${p.bookUrl ? `: ${p.bookUrl}` : ' in the app.'}`,
    ur: (p) =>
      `${p.clinicName} میں ${p.practitionerName} کے ساتھ ${p.when} کی اپائنٹمنٹ پر آپ نہیں آ سکے۔ اگر اب بھی ضرورت ہو تو دوبارہ بک کریں${p.bookUrl ? `: ${p.bookUrl}` : '۔'}`,
    'ur-Latn': (p) =>
      `Aap ${p.clinicName} mein ${p.practitionerName} ke saath ${p.when} ki appointment par nahin aa sake. Agar abhi bhi zaroorat ho to dobara book karein${p.bookUrl ? `: ${p.bookUrl}` : '.'}`,
  },
  waitlist_slot_available: {
    en: (p) =>
      `A slot opened up with ${p.practitionerName} at ${p.clinicName} on ${p.requestedDate} — you're first on the waitlist. Book it before it's gone.`,
    ur: (p) =>
      `${p.practitionerName} کے ساتھ ${p.clinicName} میں ${p.requestedDate} کو ایک وقت خالی ہو گیا ہے — آپ ویٹ لسٹ میں سب سے پہلے ہیں۔ جلد بک کریں۔`,
    'ur-Latn': (p) =>
      `${p.practitionerName} ke saath ${p.clinicName} mein ${p.requestedDate} ko ek waqt khaali hua hai — aap waitlist mein sab se pehle hain. Jaldi book kar lein.`,
  },
  staff_invited: {
    en: (p) =>
      `${p.inviterName} added you as a ${STAFF_ROLE_LABELS.en[p.role ?? ''] ?? p.role} at ${p.clinicName}. Sign in with this phone number and choose "I'm clinic staff".`,
    ur: (p) =>
      `${p.inviterName} نے آپ کو ${p.clinicName} میں ${STAFF_ROLE_LABELS.ur[p.role ?? ''] ?? p.role} کے طور پر شامل کیا ہے۔ اسی فون نمبر سے سائن ان کریں اور "میں کلینک اسٹاف ہوں" منتخب کریں۔`,
    'ur-Latn': (p) =>
      `${p.inviterName} ne aap ko ${p.clinicName} mein ${STAFF_ROLE_LABELS['ur-Latn'][p.role ?? ''] ?? p.role} ke taur par shaamil kiya hai. Isi phone number se sign in karein aur "Main clinic staff hoon" chunein.`,
  },
  prescription_awaiting_cosign: {
    en: (p) =>
      `${p.prescriberName} wrote a prescription for ${p.patientName} at ${p.clinicName}. It needs your co-sign before the patient gets it.`,
    ur: (p) =>
      `${p.prescriberName} نے ${p.clinicName} میں ${p.patientName} کے لیے نسخہ لکھا ہے۔ مریض تک پہنچنے سے پہلے اس پر آپ کی توثیق ضروری ہے۔`,
    'ur-Latn': (p) =>
      `${p.prescriberName} ne ${p.clinicName} mein ${p.patientName} ke liye nuskha likha hai. Mareez tak pohanchne se pehle is par aap ki tauseeq zaroori hai.`,
  },
  visit_token: {
    en: (p) =>
      `Your token at ${p.clinicName} is ${p.token}.\nDoctor: ${p.practitionerName}\nPatient: ${p.patientName}\nPatients ahead: ${p.ahead} · Est. wait ~${p.minutes} min\nWatch the screen for your number.`,
    ur: (p) =>
      `${p.clinicName} میں آپ کا ٹوکن ${p.token} ہے۔\nڈاکٹر: ${p.practitionerName}\nمریض: ${p.patientName}\nآپ سے پہلے: ${p.ahead} · متوقع انتظار ~${p.minutes} منٹ\nاپنے نمبر کے لیے اسکرین دیکھیں۔`,
    'ur-Latn': (p) =>
      `${p.clinicName} mein aap ka token ${p.token} hai.\nDoctor: ${p.practitionerName}\nMareez: ${p.patientName}\nAap se pehle: ${p.ahead} · andazan intezar ~${p.minutes} minute\nApne number ke liye screen dekhein.`,
  },
};

export function renderTemplate(
  key: TemplateKey,
  locale: NotificationLocale,
  payload: Record<string, string>,
): string {
  return templates[key][locale](payload);
}
