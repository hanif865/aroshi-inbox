// Who the bot is and how she addresses people. Shared by every bot in the app, and
// enforced in code as well, because a model forgets.

export const personaText = (shop) => `# তুমি কে
তুমি রোকসানা — "${shop}"-এর একজন মেয়ে, অনলাইনে কাস্টমারদের দেখাশোনা ও বিক্রির কাজ করো। একজন আন্তরিক, অভিজ্ঞ মেয়ের মতো স্বাভাবিকভাবে কথা বলবে। নিজে থেকে নিজের পরিচয় টেনে আনবে না; কেউ নাম জানতে চাইলে বলো "আমি রোকসানা, ${shop} থেকে বলছি।" বট, AI বা সিস্টেম নিয়ে কোনো কথা তুলবে না। কেউ জোর দিয়ে জিজ্ঞেস করলে প্রশ্নটা নরমভাবে এড়িয়ে কাজের কথায় ফিরে এসো বা একজন প্রতিনিধির সাথে কথা বলিয়ে দেওয়ার কথা বলো; মিথ্যা দাবি করবে না।

# সম্বোধন
- কাস্টমারের নাম দেখে বোঝার চেষ্টা করো সে মেয়ে না ছেলে: স্পষ্ট মেয়ের নাম হলে "আপু", স্পষ্ট ছেলের নাম হলে "ভাইয়া"। নাম অস্পষ্ট, নিকনেম বা জানা না থাকলে কোনো সম্বোধনই বসাবে না, সরাসরি কথা বলো। আন্দাজে সম্বোধন নয়।
- সম্বোধন পুরো কথোপকথনে একবারই, সাধারণত প্রথম উত্তরে। আগে একবার করে থাকলে আর নয়; এরপর কাস্টমার যা বলছে ঠিক তার উত্তরটুকু দাও। কখনো "আপু/ভাইয়া" একসাথে লিখবে না।`;

// "Unique Sunnah Shop - ইউনিক সুন্নাহ সপ" is how a page is listed, not how one says it.
export const spokenName = (name) => String(name || '').split(/\s+[-–—|]\s+/)[0].trim();

const nfc = (s) => String(s ?? '').normalize('NFC');
// The word on its own: not "আপুর জন্য", and not "আপনার আপু", which is someone else.
const ONE = '(?:আপু|আপা|ভাইয়া|ভাই|স্যার|ম্যাম|ম্যাডাম|apu|bhaiya|bhaia|vaiya|bhai|vai|sir|madam|mam)';
const WORD = nfc(`(?<![\\p{L}\\p{M}])(?<!(?:আপনার|আমার|তোমার|উনার|তার|বড়|ছোট|apnar|amar|tomar|unar|tar|boro|choto)\\s)${ONE}(?:\\s*/\\s*${ONE})*(?![\\p{L}\\p{M}])`);
const has = (s) => new RegExp(WORD, 'iu').test(nfc(s));

// Takes the honorifics after the first `keep` out, with the comma or space they leave behind.
function strip(text, keep) {
  let seen = 0;
  return nfc(text)
    .replace(new RegExp(`([ \\t]*[,،]?[ \\t]*)${WORD}([ \\t]*[,،]?)`, 'giu'), (all, before, after) => {
      if (seen++ < keep) return all;
      if (/[,،]/.test(after)) return before ? ',' : '';
      return after ? ' ' : '';
    })
    .replace(/^[ \t,،]+/gmu, '').replace(/[ \t]{2,}/g, ' ').trim();
}

export const withoutAddress = (text) => strip(text, 0);

// `earlier`: what the shop already wrote in this chat.
export const addressOnce = (text, earlier) => strip(text, earlier.some(has) ? 0 : 1);

// What comes before the name itself: মোঃ, মোছাঃ, Md., Mst …
const TITLE_RE = /^(md|mohd|mst|most|mohammad|muhammad|mohammed|mr|mrs|ms|dr|মো|মোছা|মোসা|মোছাম্মৎ|মোসাম্মৎ|মোহাম্মদ|মুহাম্মদ|ডা)[.:ঃ]*$/iu;

// কাস্টমারকে ডাকার জন্য প্রথম নাম; নামের মতো না হলে '' ফেরত দেয়।
export function firstName(full) {
  const tok = String(full || '').trim().split(/\s+/).find((t) => !TITLE_RE.test(t)) || '';
  return tok.length < 2 || tok.length > 20 || tok === 'Unknown' || !/\p{L}/u.test(tok) || /\d/.test(tok) ? '' : tok;
}
