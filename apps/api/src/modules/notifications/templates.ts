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
  | 'pre_visit_form_24h'
  | 'pre_visit_form_2h'
  | 'patient_checked_in'
  | 'appointment_no_show'
  | 'appointment_delayed'
  | 'waitlist_slot_available'
  | 'staff_invited'
  | 'prescription_awaiting_cosign'
  | 'visit_token'
  | 'day_closed'
  | 'payment_receipt'
  | 'prescription_returned'
  | 'task_assigned'
  | 'red_flag_reported'
  | 'visit_summary'
  | 'refill_due'
  | 'refill_last_day'
  | 'lab_report_ready'
  | 'bill_sent'
  | 'payment_refunded'
  | 'call_guest_invite'
  | 'clinic_email'
  | 'chat_reply'
  | 'chat_declined'
  | 'chat_request';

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

const PAYMENT_METHOD_LABELS: Record<
  NotificationLocale,
  Record<string, string>
> = {
  en: {
    cash: 'Cash',
    jazzcash: 'JazzCash',
    easypaisa: 'Easypaisa',
    card: 'Card',
  },
  ur: {
    cash: 'نقد',
    jazzcash: 'جاز کیش',
    easypaisa: 'ایزی پیسہ',
    card: 'کارڈ',
  },
  'ur-Latn': {
    cash: 'Naqd',
    jazzcash: 'JazzCash',
    easypaisa: 'Easypaisa',
    card: 'Card',
  },
};

/** "Rs 2,500", in every language. */
const rupees = (amount: number | string | undefined) =>
  `Rs ${Number(amount).toLocaleString('en-US')}`;

/** A payment method as people say it; the brand names stay as they are. */
const walletName = (method: string | undefined) =>
  method === 'jazzcash'
    ? 'JazzCash'
    : method === 'easypaisa'
      ? 'Easypaisa'
      : 'card';

/** Counted cash against expected: p.difference is "0", "500" or "-500". */
function drawerLine(
  p: Record<string, string>,
  words: { balanced: string; over: string; short: string },
): string {
  const difference = Number(p.difference);
  if (difference === 0) return words.balanced;
  return `${rupees(Math.abs(difference))} ${difference > 0 ? words.over : words.short}`;
}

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
  // `person`: a family member's name, or empty for the account holder's own visit.
  pre_visit_form_24h: {
    en: (p) =>
      `Please fill in the pre-visit form for ${p.person ? `${p.person}'s` : 'your'} appointment with ${p.practitionerName} tomorrow at ${p.when}. It takes about 2 minutes and helps the doctor prepare.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `براہ کرم ${p.person ? `${p.person} کی` : 'اپنی'} کل ${p.when} پر ${p.practitionerName} کے ساتھ اپائنٹمنٹ سے پہلے کا فارم بھر دیں۔ اس میں تقریباً 2 منٹ لگتے ہیں اور ڈاکٹر کو تیاری میں مدد ملتی ہے۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `Barah-e-karam ${p.person ? `${p.person} ki` : 'apni'} kal ${p.when} par ${p.practitionerName} ke saath appointment se pehle ka form bhar dein. Is mein taqreeban 2 minute lagte hain aur doctor ko tayyari mein madad milti hai.${p.url ? `\n${p.url}` : ''}`,
  },
  pre_visit_form_2h: {
    en: (p) =>
      `${p.person ? `${p.person}'s` : 'Your'} appointment with ${p.practitionerName} is at ${p.when}. If you can, fill in the pre-visit form before you arrive.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.person ? `${p.person} کی` : 'آپ کی'} اپائنٹمنٹ ${p.when} پر ${p.practitionerName} کے ساتھ ہے۔ ہو سکے تو آنے سے پہلے فارم بھر دیں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.person ? `${p.person} ki` : 'Aap ki'} appointment ${p.when} par ${p.practitionerName} ke saath hai. Ho sake to aane se pehle form bhar dein.${p.url ? `\n${p.url}` : ''}`,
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
  day_closed: {
    en: (p) =>
      `${p.clinicName}: ${p.closedByName || 'The front desk'} closed ${p.day}.\nCollected: ${rupees(p.collected)}${Number(p.refunded) > 0 ? `\nRefunded: ${rupees(p.refunded)}` : ''}\nCash expected: ${rupees(p.expected)}\nCash counted: ${rupees(p.counted)}\nDrawer: ${drawerLine(p, { balanced: 'balanced', over: 'over', short: 'short' })}${p.note ? `\nNote: ${p.note}` : ''}`,
    ur: (p) =>
      `${p.clinicName}: ${p.closedByName || 'فرنٹ ڈیسک'} نے ${p.day} کا دن بند کر دیا۔\nکل وصولی: ${rupees(p.collected)}${Number(p.refunded) > 0 ? `\nواپس کیے: ${rupees(p.refunded)}` : ''}\nمتوقع نقد: ${rupees(p.expected)}\nگنا ہوا نقد: ${rupees(p.counted)}\nدراز: ${drawerLine(p, { balanced: 'برابر', over: 'زیادہ', short: 'کم' })}${p.note ? `\nنوٹ: ${p.note}` : ''}`,
    'ur-Latn': (p) =>
      `${p.clinicName}: ${p.closedByName || 'Front desk'} ne ${p.day} ka din band kar diya.\nKul wusooli: ${rupees(p.collected)}${Number(p.refunded) > 0 ? `\nWapas kiye: ${rupees(p.refunded)}` : ''}\nMutawaqqa naqd: ${rupees(p.expected)}\nGina hua naqd: ${rupees(p.counted)}\nDaraaz: ${drawerLine(p, { balanced: 'barabar', over: 'zyada', short: 'kam' })}${p.note ? `\nNote: ${p.note}` : ''}`,
  },
  payment_receipt: {
    en: (p) =>
      `${p.clinicName}: payment received.\nReceipt: ${p.receipt}\nPatient: ${p.patientName}\nPaid: ${rupees(p.amount)} (${PAYMENT_METHOD_LABELS.en[p.method ?? ''] ?? p.method})\nDate: ${p.when}${p.ntn ? `\nNTN: ${p.ntn}` : ''}\nThank you.`,
    ur: (p) =>
      `${p.clinicName}: ادائیگی وصول ہو گئی۔\nرسید: ${p.receipt}\nمریض: ${p.patientName}\nادا شدہ: ${rupees(p.amount)} (${PAYMENT_METHOD_LABELS.ur[p.method ?? ''] ?? p.method})\nتاریخ: ${p.when}${p.ntn ? `\nNTN: ${p.ntn}` : ''}\nشکریہ۔`,
    'ur-Latn': (p) =>
      `${p.clinicName}: adaigi wusool ho gayi.\nReceipt: ${p.receipt}\nMareez: ${p.patientName}\nAda shuda: ${rupees(p.amount)} (${PAYMENT_METHOD_LABELS['ur-Latn'][p.method ?? ''] ?? p.method})\nTareekh: ${p.when}${p.ntn ? `\nNTN: ${p.ntn}` : ''}\nShukriya.`,
  },
  task_assigned: {
    en: (p) =>
      `${p.assignedByName} gave you a ${p.priority === 'high' ? 'high-priority ' : ''}task at ${p.clinicName}, due ${p.dueOn}. Open Tasks to read it.`,
    ur: (p) =>
      `${p.assignedByName} نے ${p.clinicName} میں آپ کو ایک ${p.priority === 'high' ? 'فوری ' : ''}کام دیا ہے۔ آخری تاریخ: ${p.dueOn}۔ پڑھنے کے لیے کام کا صفحہ کھولیں۔`,
    'ur-Latn': (p) =>
      `${p.assignedByName} ne ${p.clinicName} mein aap ko ek ${p.priority === 'high' ? 'fori ' : ''}kaam diya hai. Aakhri tareekh: ${p.dueOn}. Parhne ke liye Kaam ka page kholein.`,
  },
  // No name or symptom in it: a phone's lock screen is not private.
  red_flag_reported: {
    en: (p) =>
      `Urgent: a patient reported a red-flag symptom on their pre-visit form at ${p.clinicName}. Open Alerts to see who and call them.`,
    ur: (p) =>
      `فوری: ${p.clinicName} میں ایک مریض نے وزٹ سے پہلے کے فارم میں خطرے کی علامت بتائی ہے۔ مریض کو دیکھنے اور کال کرنے کے لیے الرٹس کا صفحہ کھولیں۔`,
    'ur-Latn': (p) =>
      `Fori: ${p.clinicName} mein ek mareez ne visit se pehle ke form mein khatre ki alamat batayi hai. Mareez ko dekhne aur call karne ke liye Alerts ka page kholein.`,
  },
  prescription_returned: {
    en: (p) =>
      `Your prescription for ${p.patientName} at ${p.clinicName} was sent back with a note. Open the co-sign page to read it and change the prescription.`,
    ur: (p) =>
      `${p.clinicName} میں ${p.patientName} کے لیے آپ کا نسخہ ایک نوٹ کے ساتھ واپس بھیجا گیا ہے۔ نوٹ پڑھنے اور نسخہ بدلنے کے لیے توثیق کا صفحہ کھولیں۔`,
    'ur-Latn': (p) =>
      `${p.clinicName} mein ${p.patientName} ke liye aap ka nuskha ek note ke saath wapas bheja gaya hai. Note parhne aur nuskha badalne ke liye tauseeq ka page kholein.`,
  },
  // No medicine names or results in these two: a phone's lock screen is not private.
  refill_due: {
    en: (p) =>
      `${p.count === '1' ? 'A medicine is' : `${p.count} medicines are`} running low. Check which in CareConnect and refill in time.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.count === '1' ? 'ایک دوا ختم ہونے والی ہے' : `${p.count} دوائیں ختم ہونے والی ہیں`}۔ CareConnect میں دیکھیں اور وقت پر دوبارہ لے لیں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.count === '1' ? 'Ek dawa khatam hone wali hai' : `${p.count} dawaiyan khatam hone wali hain`}. CareConnect mein dekhein aur waqt par dobara le lein.${p.url ? `\n${p.url}` : ''}`,
  },
  // `count`: running out tomorrow; `low`: others running low, told in the same message.
  refill_last_day: {
    en: (p) =>
      `${p.count === '1' ? 'A medicine runs' : `${p.count} medicines run`} out tomorrow. Refill today so you don't miss a dose.${p.low && p.low !== '0' ? ` ${p.low === '1' ? 'Another is' : `${p.low} more are`} running low.` : ''}${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.count === '1' ? 'ایک دوا کل ختم ہو جائے گی' : `${p.count} دوائیں کل ختم ہو جائیں گی`}۔ آج ہی دوبارہ لے لیں تاکہ کوئی خوراک نہ چھوٹے۔${p.low && p.low !== '0' ? ` ${p.low === '1' ? 'ایک اور دوا ختم ہونے والی ہے' : `${p.low} اور دوائیں ختم ہونے والی ہیں`}۔` : ''}${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.count === '1' ? 'Ek dawa kal khatam ho jayegi' : `${p.count} dawaiyan kal khatam ho jayengi`}. Aaj hi dobara le lein taake koi khurak na chhoote.${p.low && p.low !== '0' ? ` ${p.low === '1' ? 'Ek aur dawa khatam hone wali hai.' : `${p.low} aur dawaiyan khatam hone wali hain.`}` : ''}${p.url ? `\n${p.url}` : ''}`,
  },
  lab_report_ready: {
    en: (p) =>
      `${p.clinicName} has added a lab report for you or a family member. Sign in to CareConnect to read it.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.clinicName} نے آپ یا آپ کے گھر کے کسی فرد کی لیب رپورٹ شامل کی ہے۔ پڑھنے کے لیے CareConnect میں سائن ان کریں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.clinicName} ne aap ya aap ke ghar ke kisi fard ki lab report shamil ki hai. Parhne ke liye CareConnect mein sign in karein.${p.url ? `\n${p.url}` : ''}`,
  },
  // The amount only: no services, as a phone's lock screen is not private.
  bill_sent: {
    en: (p) =>
      `${p.clinicName} has sent you a bill for ${rupees(p.amount)}. Pay it in CareConnect by JazzCash, Easypaisa or card.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.clinicName} نے آپ کو ${rupees(p.amount)} کا بل بھیجا ہے۔ اسے CareConnect میں JazzCash، Easypaisa یا کارڈ سے ادا کریں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.clinicName} ne aap ko ${rupees(p.amount)} ka bill bheja hai. Ise CareConnect mein JazzCash, Easypaisa ya card se ada karein.${p.url ? `\n${p.url}` : ''}`,
  },
  // A payment that came through after the bill had been settled another way.
  payment_refunded: {
    en: (p) =>
      `${p.from}: your ${walletName(p.method)} payment of ${rupees(p.amount)} came through after the bill was already settled, so it has been refunded. It can take a few days to show.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.from}: آپ کی ${rupees(p.amount)} کی ${walletName(p.method)} ادائیگی بل ادا ہو جانے کے بعد پہنچی، اس لیے واپس کر دی گئی ہے۔ رقم نظر آنے میں چند دن لگ سکتے ہیں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.from}: aap ki ${rupees(p.amount)} ki ${walletName(p.method)} adaigi bill ada ho jane ke baad pohanchi, is liye wapas kar di gayi hai. Raqam nazar aane mein chand din lag sakte hain.${p.url ? `\n${p.url}` : ''}`,
  },
  // No diagnosis or medicines in it: a phone's lock screen is not private.
  visit_summary: {
    en: (p) =>
      `${p.clinicName}: the summary of your visit to ${p.practitionerName} on ${p.when} is ready.${p.summaryUrl ? `\n${p.summaryUrl}` : ''}`,
    ur: (p) =>
      `${p.clinicName}: ${p.when} کو ${p.practitionerName} کے ساتھ آپ کے معائنے کا خلاصہ تیار ہے۔${p.summaryUrl ? `\n${p.summaryUrl}` : ''}`,
    'ur-Latn': (p) =>
      `${p.clinicName}: ${p.when} ko ${p.practitionerName} ke saath aap ke muaine ka khulasa tayyar hai.${p.summaryUrl ? `\n${p.summaryUrl}` : ''}`,
  },
  // A caregiver asked into a video visit. Who it's for and with whom, nothing medical.
  call_guest_invite: {
    en: (p) =>
      `${p.inviterName} has invited you to join ${p.personName}'s video visit with ${p.practitionerName} on CareConnect. Open this link to join now:\n${p.url}`,
    ur: (p) =>
      `${p.inviterName} نے آپ کو CareConnect پر ${p.practitionerName} کے ساتھ ${p.personName} کی ویڈیو ملاقات میں شامل ہونے کی دعوت دی ہے۔ ابھی شامل ہونے کے لیے یہ لنک کھولیں:\n${p.url}`,
    'ur-Latn': (p) =>
      `${p.inviterName} ne aap ko CareConnect par ${p.practitionerName} ke saath ${p.personName} ki video mulaqat mein shamil hone ki dawat di hai. Abhi shamil hone ke liye yeh link kholein:\n${p.url}`,
  },
  // Written by the clinic (ScheduledEmailsService), name and signature in,
  // in whatever language they wrote it.
  clinic_email: {
    en: (p) => p.text ?? '',
    ur: (p) => p.text ?? '',
    'ur-Latn': (p) => p.text ?? '',
  },
  // Secure chat: who wrote, never what (a lock screen is not private).
  chat_reply: {
    en: (p) =>
      `${p.clinicName} has replied to your message on CareConnect. Open Messages to read it.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.clinicName} نے CareConnect پر آپ کے پیغام کا جواب دیا ہے۔ پڑھنے کے لیے پیغامات کھولیں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.clinicName} ne CareConnect par aap ke paigham ka jawab diya hai. Parhne ke liye Messages kholein.${p.url ? `\n${p.url}` : ''}`,
  },
  chat_declined: {
    en: (p) =>
      `${p.clinicName} can't answer this by chat. If you need to see a doctor, please book a visit.${p.url ? `\n${p.url}` : ''}`,
    ur: (p) =>
      `${p.clinicName} اس کا جواب چیٹ پر نہیں دے سکتا۔ اگر آپ کو ڈاکٹر سے ملنا ہے تو براہ کرم وقت لیں۔${p.url ? `\n${p.url}` : ''}`,
    'ur-Latn': (p) =>
      `${p.clinicName} is ka jawab chat par nahin de sakta. Agar aap ko doctor se milna hai to baraye meharbani waqt lein.${p.url ? `\n${p.url}` : ''}`,
  },
  chat_request: {
    en: (p) =>
      `A patient has written to ${p.clinicName} on CareConnect. Open Messages to accept or decline it.`,
    ur: (p) =>
      `ایک مریض نے CareConnect پر ${p.clinicName} کو لکھا ہے۔ قبول یا رد کرنے کے لیے پیغامات کھولیں۔`,
    'ur-Latn': (p) =>
      `Ek mareez ne CareConnect par ${p.clinicName} ko likha hai. Qabool ya radd karne ke liye Messages kholein.`,
  },
};

export function renderTemplate(
  key: TemplateKey,
  locale: NotificationLocale,
  payload: Record<string, string>,
): string {
  return templates[key][locale](payload);
}
