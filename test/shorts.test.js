// The one-word messages customers really send (read from our chats, January 2027) and what the bot is told about them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shortHints } from '../src/shorts.js';

const us = (text) => ({ from_page: 1, text });
const them = (text, attachments = null) => ({ from_page: 0, text, attachments });
const hint = (...messages) => shortHints(messages, { selling: true });
const MENU = 'আপনি মুলত বেল্ট টি কি সমস্যার জন্য নিতে চাচ্ছেন? A: তল পেট ঝুলে যাওয়ার সমস্যা B: পেটে অতিরিক্ত চর্বি জমে যাওয়ার সমস্যা C: কোমরে/পিঠে ব্যাথা D: ভিন্ন কোন সমস্যার জন্য?';
const SIZE = 'সাইজ ঠিক করতে আপনার কোমরের মাপ বা ওজন কত?';

test('misspelt price words mean the price', () => {
  for (const t of ['Price', 'pirce', 'Prise', 'prize', 'প্রাইজ', 'Dam', 'pp plz', 'Price koto', 'দামকত']) assert.match(hint(them(t)), /দাম জানতে চায়/, t);
  for (const t of ['koto', 'Kto', 'কতো?']) assert.match(hint(us('সাইজ M, L আছে।'), them(t)), /দাম জানতে চায়/, t);
});

test('letters are read from the list we sent', () => {
  for (const t of ['A', 'a.']) { const h = hint(us(MENU), them(t)); assert.match(h, /তল পেট ঝুলে/); assert.doesNotMatch(h, /অতিরিক্ত চর্বি/); }
  for (const t of ['A B', 'ab', 'A,,,B', 'A and B', 'a.b', '1 2', 'ক খ']) assert.match(hint(us(MENU), them(t)), /তল পেট ঝুলে[^]*অতিরিক্ত চর্বি/, t);
  assert.match(hint(us(MENU), them('A'), them('Ar'), them('B')), /তল পেট ঝুলে[^]*অতিরিক্ত চর্বি/);
  assert.match(hint(us(MENU), us('দিনে ৭–৮ ঘণ্টা ব্যবহার করবেন।'), them('C')), /কোমরে\/পিঠে/);
  assert.equal(hint(us('আচ্ছা।'), them('b')), '', 'no list, no guess');
});

test('a bare number after asking waist or weight is one of them', () => {
  assert.match(hint(us(SIZE), them('38')), /38 ইঞ্চি কোমর/);
  assert.match(hint(us(SIZE), them('৬১')), /৬১ কেজি ওজন/);
  assert.match(hint(us('আপনার ওজন কত?'), them('45')), /45 কেজি ওজন/);
  assert.match(hint(us('কোমরের মাপ কত ইঞ্চি?'), them('50')), /50 ইঞ্চি কোমর/);
  assert.match(hint(us('কয় পিস নিবেন?'), them('2')), /2 পিস/);
  assert.match(hint(us(SIZE), them('350')), /দামের অংক/);
  assert.equal(hint(us('আচ্ছা।'), them('38')), '');
  assert.match(hint(us('আপনার ওজন এবং কোমরের সাইজ ?'), them('42')), /42 ইঞ্চি কোমর/);
  assert.match(hint(us('কোমরের মাপ কত?'), them('75')), /75 কেজি ওজন/, 'no one is that wide');
  for (const t of ['42', '34', '75']) assert.equal(hint(us(MENU), them(t)), '', 'not two letters of the list, and the list asks no measure');
  assert.match(hint(us(MENU), us('কয় পিস নিবেন?'), them('2')), /2 পিস/);
});

test('hi gets the first selling question, not "what do you want to know"', () => {
  for (const t of ['Hi', 'hii', 'Hlw apu', 'হাই', 'আসসালামু আলাইকুম']) assert.match(hint(them(t)), /প্রথম প্রশ্ন/, t);
  assert.doesNotMatch(shortHints([them('Hi')], { selling: false }), /প্রথম প্রশ্ন/, 'someone who has ordered is not sold to');
});

test('"Get offers" is a button of Facebook: price and offer, never "no offer"', () => {
  for (const t of ['Get offers', 'অফার পান']) assert.match(hint(them(t)), /"অফার নেই" বলবে না/, t);
});

test('yes, oh and ok: an answer to our question, or heard and understood', () => {
  for (const t of ['হুম', 'Hmm', 'ji', 'হ্যাঁ', 'ha']) assert.match(hint(us('আপনি কোন সমস্যার জন্য নিতে চাচ্ছেন?'), them(t)), /শেষ প্রশ্নের উত্তর/, t);
  for (const t of ['ও', 'oh', 'ওহ', 'Oo', 'ok', 'আচ্ছা', 'ও আচ্ছা']) {
    const h = hint(us('পেট টাইট রাখে।'), them(t));
    assert.match(h, /বুঝেছে/, t); assert.match(h, /পরের/, t);
    assert.doesNotMatch(shortHints([us('পেট টাইট রাখে।'), them(t)], { selling: false }), /পরের/, t);
  }
});

test('asking what or why, calling, and waiting', () => {
  for (const t of ['মানে', 'ki?', 'কি']) assert.match(hint(us('১ পিস ৩৫০৳।'), them(t)), /সহজ করে/, t);
  for (const t of ['kno', 'কেন?']) assert.match(hint(us('মোবাইল নম্বরটা দিন।'), them(t)), /কারণ/, t);
  for (const t of ['আপু', 'vai', 'bolen', '?', '...']) assert.match(hint(us('১ পিস ৩৫০৳।'), them(t)), /অপেক্ষায়/, t);
});

test('a real question is not buried under hints', () => {
  assert.equal(hint(them('Hi'), them('সাইজ কি কি আছে?')), '');
  assert.equal(hint(them('আপনাদের দোকান কোথায়')), '');
  assert.equal(hint(them('Hi'), them('', [{ mime_type: 'image/jpeg' }])), '');
  assert.match(hint(them('apu', null), them('pp')), /দাম জানতে চায়/);
  assert.equal(hint(us('১ পিস ৩৫০৳।')), '');
});
