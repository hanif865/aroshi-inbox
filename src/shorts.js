// What customers mean by the one-word messages they send most, in Bangladesh: "pp", "A B", "38", "হুম", "?".
// Read from our own chats and how staff answered them. Left alone, the model asks back what was meant
// or ends the talk with "জি।". The hint is added only when such a message waits for an answer.
import { unansweredCustomerMessages } from './signals.js';

const nfc = (s) => String(s || '').normalize('NFC');
const keyOf = (text) => nfc(text).toLowerCase().replace(/[\p{P}\p{S}\p{Extended_Pictographic}\u200d\ufe0f]+/gu, ' ').replace(/\s+/g, ' ').trim();
const rx = (src) => new RegExp(`^(?:${nfc(src)})$`, 'iu');
const number = (s) => Number(s.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)));

const CALL = '(?:আপু|আপা|ভাই|ভাইয়া|apu|apo|vai|vaiya|bhai|sir|স্যার)';
const PRICE = '(?:p ?p+|পিপি|price?s?|pri[sz]e?|prais|pirce|prc|dam|দাম|প্রাইস|প্রাইজ)';
const MUCH = '(?:koto|kto|kot|কত|কতো)';
const PRICE_RE = rx(`(?:${CALL} )?${PRICE} ?${MUCH}?(?: (?:taka|টাকা|plz|pls|please|${CALL}))?|${MUCH} ?${PRICE}`);
const MUCH_RE = rx(`${MUCH}(?: ?(?:taka|tk|টাকা))?(?: ${CALL})?`);
const HELLO_RE = rx(`(?:h+i+|h+l+w+|hle|hea|he?a?llo|helo|হাই|হায়|হ্যালো|হেলো|(?:আ|ও|a|wa)?\\S*(?:সালামু?|salamu?) ?(?:আলাইকুম|ওয়ালাইকুম|alaikum|walaikum)|আসসালামুয়ালাইকুম|assalamualaikum|salam|সালাম)(?: ${CALL})?`);
const OFFER_RE = rx('get offers?|অফার পান|offers?|অফার');
const YES_RE = rx(`(?:হুম+|হু+|হম|hu+m+|h+m+|জি|জ্বি|জ্বী|জী|ji+|jee|ha+|hae+|হা|হ্যা|হ্যাঁ|হাঁ|হ|হে|yes)(?: ${CALL})?`);
const HEARD_RE = rx(`(?:(?:ও+|ওহ+|o+h*|ohh+) ?)?(?:ok+a?y?|ওকে|আচ্ছা|ac+h*a|ঠিক আছে|thik ac?he)(?: ${CALL})?|ও+|ওহ+|ওওহ|o+h*`);
const WHAT_RE = rx('মানে|mane|ki|কি|কী|what|বুঝ(?:ি|লাম) ?(?:নি|না|নাই)|buj(?:h)?(?:i|lam) ?(?:ni|na|nai)');
const WHY_RE = rx('k[ae]?no|কেন|কেনো');
const CALLING_RE = rx(`${CALL}|(?:${CALL} )?(?:bolen|bolun|বলেন|বলুন)`);

// "A B", "ab", "1 2", "ক ও খ" -> [0, 1]
function picks(key) {
  if (/[\d০-৯]{2}/.test(key)) return null; // 42 is a waist, not the fourth and the second
  const k = key.replace(/(?<![\p{L}\p{M}])(?:and|r|ar|ও|আর)(?![\p{L}\p{M}])/gu, ' ').replace(/\s+/g, '');
  const found = ['abcd', 'কখগঘ', '1234', '১২৩৪'].find((set) => k && k.length <= 4 && [...k].every((c) => set.includes(c)));
  return found ? [...new Set([...k].map((c) => found.indexOf(c)))] : null;
}
// The newest list "A: … B: …" among our last messages.
function listWeSent(history) {
  for (const m of history.filter((x) => x.from_page).slice(-6).reverse()) {
    const parts = nfc(m.text).split(/(?:^|\s)([A-D])\s*[:.)]\s*/);
    if (parts.length >= 5) return 'ABCD'.split('').map((l) => { const i = parts.indexOf(l); return i < 0 ? '' : parts[i + 1].replace(/\s+/g, ' ').trim().slice(0, 80); });
  }
  return null;
}

function numberHint(key, asked) {
  const [, digits] = /^([\d০-৯]{1,3})$/.exec(key) || [];
  if (!digits) return '';
  const n = number(digits);
  // Asked for a measure, not "কোমরে/পিঠে ব্যথা" in a list of troubles.
  const waist = /(?:কোমর|komor)\S*\s+(?:মাপ|সাইজ|map|size|কত|koto)|ইঞ্চি|inch/iu.test(asked); const weight = /ওজন|ojon|weight/iu.test(asked);
  if (n >= 200) return `"${digits}" দামের অংক: এই দাম ঠিক কি না জানতে চায়। দাম জানতে চাওয়ার মতোই ধরো`;
  if ((waist || weight) && n >= 20) return `"${digits}" মানে ${(waist && n < (weight ? 50 : 60)) ? `${digits} ইঞ্চি কোমর` : `${digits} কেজি ওজন`}। একক জিজ্ঞেস না করে এটাই নোট করো`;
  if (n >= 1 && n <= 10 && /পিস|কয়টা|কয়টা|piece|pis/iu.test(asked)) return `"${digits}" মানে ${digits} পিস`;
  return '';
}

const NEXT = '[শপের তথ্য]-এর নিয়মে পরের যে একটা তথ্য এখন চাওয়ার কথা আর আগে চাওয়া হয়নি, সেটা চাও। সব চাওয়া হয়ে থাকলে, বা সে পরে নেবে বা নেবে না বলে থাকলে, কিছু চাইবে না';

// history: oldest first. selling: a new customer, not one who has ordered.
export function shortHints(history, { selling }) {
  const open = unansweredCustomerMessages(history);
  if (!open.length) return '';
  const ours = history.findLast((m) => m.from_page);
  const asked = nfc(ours && ours.text);
  const list = listWeSent(history);
  const about = new Set(); const mood = new Set(); // what it is about; what a lone word does in the talk
  let more = false;
  for (const m of open) {
    const key = keyOf(m.text);
    const chosen = list && picks(key);
    const meant = chosen && chosen.map((i) => list[i]).filter(Boolean);
    const num = numberHint(key, asked);
    if (m.attachments && m.attachments.length) more = true;
    else if (num) about.add(num);
    else if (meant && meant.length) for (const x of meant) about.add(`আমাদের পাঠানো তালিকা থেকে বেছেছে: ${x}`);
    else if (PRICE_RE.test(key) || MUCH_RE.test(key)) about.add('দাম জানতে চায়');
    else if (OFFER_RE.test(key)) about.add('ফেসবুকের বাটন চাপলে এই লেখা আসে: দাম আর অফার জানতে চায়। "অফার নেই" বলবে না, দাম বলার নিয়মটাই মানো');
    else if (HELLO_RE.test(key)) {
      mood.add(selling
        ? 'শুধু সম্ভাষণ: ছোট জবাব দিয়ে সাথেই [শপের তথ্য]-এ কাস্টমারকে বিক্রির যে প্রথম প্রশ্ন করার কথা, সেটা করো (যেমন কোন সমস্যা বা দরকারে নিতে চান)। শুধু "কী জানতে চান?" নয়। উত্তর আগেই জানা থাকলে বা প্রশ্নটা করা হয়ে থাকলে আবার নয়'
        : 'শুধু সম্ভাষণ: ছোট জবাব দিয়ে জিজ্ঞেস করো কীভাবে সাহায্য করা যায়');
    } else if (YES_RE.test(key) && /[?？]/.test(asked)) {
      mood.add('এটা আমাদের শেষ প্রশ্নের উত্তর: হ্যাঁ। "কোন", "কী" বা "কত" জিজ্ঞেস করে থাকলে হ্যাঁ দিয়ে উত্তর হয় না: দুই-তিনটা বিকল্প দিয়ে সহজ করে আবার জিজ্ঞেস করো');
    } else if (YES_RE.test(key) || HEARD_RE.test(key)) {
      mood.add(`আমাদের কথাটা বুঝেছে, নতুন কিছু জানতে চায়নি। এর মানে জিজ্ঞেস করবে না।${selling ? ` শুধু "জি" বা "আচ্ছা" লিখে থেমো না: ${NEXT}` : ' এক-দুই শব্দে জবাব দাও'}`);
    } else if (WHAT_RE.test(key)) mood.add('আমাদের শেষ কথাটা বোঝেনি: সেটাই আরও সহজ করে বলো, নতুন কিছু চেয়ো না');
    else if (WHY_RE.test(key)) mood.add('আমাদের শেষ কথাটার কারণ জানতে চায়: কারণটা বলো। ফোন নম্বর চাওয়ার কারণ: প্রতিনিধি কল করে সব বুঝিয়ে অর্ডার ঠিক করে দেবেন');
    else if (CALLING_RE.test(key) || (!key && /[?？.…]/u.test(m.text || ''))) mood.add('ডাকছে বা উত্তরের অপেক্ষায়। তার আগের কোনো কথার উত্তর বাকি থাকলে সেটাই দাও; না থাকলে আমাদের শেষ কথাটা সহজ করে আবার বলো');
    else if (key.length > 3) more = true; // something of substance; the lone words around it do not matter
  }
  const say = [...about, ...(more || about.size ? [] : mood)];
  return say.length ? `\n\n[কাস্টমারের ছোট মেসেজের মানে]\n${say.map((s) => `- ${s}।`).join('\n')}` : '';
}
