import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyConversation, isSystemNotice, priceViolation, quotedPrices } from '../src/signals.js';

const NOTE = `- স্লিমিং বেল্ট: ১ পিস ৩৫০৳, ২ পিস ৬০০৳। (২ পিস = ৬০০৳, কখনো ৭০০/১২০০ নয়।)
- এনার্জি বুস্টার ৮০০ টাকা।`;
const tier = (text, lead = { status: 'new' }, conv = {}) =>
  classifyConversation(conv, lead, [{ from_page: 0, text }]).tier;

test('pre-sale questions stay new leads', () => {
  for (const t of ['ডেলিভারি চার্জ কত?', 'delivery koto din lagbe', 'কবে পাবো অর্ডার করলে?', 'কাজ না হলে রিটার্ন করা যাবে?',
    'কালার চেঞ্জ করা যাবে?', 'টাকা ফেরত দিবেন কাজ না করলে?', 'হাতে পেয়ে টাকা দিব?', 'এটা কি নকল?', 'দাম কত?', 'আমি অর্ডার করতে চাই']) {
    assert.equal(tier(t), 'high', t);
  }
});

test('customers who already ordered are recognised, in either Unicode spelling', () => {
  for (const t of ['আমি হাতে পেয়েছি', 'পেয়ে গেছি আপু', 'আমার পার্সেল কই', 'এখনো পাইনি', 'অর্ডার করেছিলাম কাল', 'order korechilam']) {
    assert.equal(tier(t.normalize('NFC')), 'low', t);
    assert.equal(tier(t.replace(/\u09af\u09bc/g, '\u09df')), 'low', t);
  }
});

test('real complaints go to staff', () => {
  assert.equal(tier('কাজ করছে না, টাকা ফেরত দিন', { status: 'done' }), 'complaint');
  assert.equal(tier('পেয়েছি কিন্তু নষ্ট', { status: 'new' }), 'complaint');
  assert.equal(tier('অর্ডার বাতিল করে দেন', { status: 'new', phone: '01700000000' }), 'complaint');
  assert.equal(tier('রিটার্ন করা যাবে?', { status: 'new', phone: '01700000000' }), 'low');
});

test('a WhatsApp number alone does not make someone a returning customer', () => {
  const lead = { status: 'new', phone: '01700000000' };
  assert.equal(tier('দাম কত?', lead, { channel: 'whatsapp' }), 'high');
  assert.equal(tier('দাম কত?', lead, { channel: 'messenger' }), 'low');
  assert.equal(tier('দাম কত?', { ...lead, order_id: 'x' }, { channel: 'whatsapp' }), 'low');
});

test('prices are checked against the shop note', () => {
  const v = (r, o = {}) => priceViolation(r, { note: NOTE, ...o });
  assert.equal(v('১ পিস ৩৫০৳, ২ পিস ৬০০৳, ডেলিভারি ফ্রি'), null);
  assert.equal(v('এনার্জি বুস্টার ৮০০ টাকা আপু'), null);
  assert.equal(v('২ পিস ৭০০ টাকা'), 'bad-price');
  assert.equal(v('৪ পিস ১২০০ টাকা'), 'bad-price');
  assert.equal(priceViolation('৪ পিস ১,২০০ টাকা', { note: NOTE + '\n৪ পিস ১২০০৳' }), null);
  assert.equal(v('দাম ৬০০ টাকা আপু'), 'qty-price');
  assert.equal(v('দাম ৬০০ টাকা আপু', { customerText: 'দুইটা নিব' }), null);
  assert.equal(v('আপনার মোট ৯৫০ টাকা', { extraPrices: [950] }), null);
  assert.equal(priceViolation('১ পিস ৩৫০ টাকা', { note: '১ পিস ৩৫০, ২ পিস ৬০০' }), null);
});

test('numbers that are not prices are ignored', () => {
  assert.deepEqual(quotedPrices('রোড ১২৩, বাসা ৪৫৬, নম্বর 01712345678, ৩০ দিন পরবেন'), []);
});

test('Facebook notices', () => {
  assert.ok(isSystemNotice('Rina replied to an ad'));
  assert.ok(!isSystemNotice('আমি অ্যাড দেখে লিখছি'));
});

test('harm from using the product is told apart from the pain it is bought for', () => {
  const health = (text, status = 'confirmed') => classifyConversation({}, { status }, [{ from_page: 0, text }]).health;
  for (const t of ['Apu porla to amar porlm hoy kalka porci pet khub betha korca', 'বেল্ট পরলে পেট ব্যথা করে', 'পরার পর চুলকায়', 'পরলে শ্বাস নিতে কষ্ট হয়', 'use korle batha kore', 'পরার পর লাল দাগ হয়ে গেছে', 'পেট অনেক ব্যথা করতেছে']) {
    assert.equal(health(t), true, t);
    assert.equal(health(t.normalize('NFD')), true, t);
  }
  assert.equal(health('কালকে পরছি, পেট ব্যথা করছে', 'new'), true, 'bought by phone, so not on record here');
  for (const t of ['কোমর ব্যথার জন্য নিতে চাই', 'বেল্ট পরলে কি কোমর ব্যথা কমবে?', 'পরলে কোমরের ব্যথা ভালো হবে?', 'komor batha kombe?', 'পেটের চর্বি কমানোর জন্য', 'পেট ঝুলে গেছে, কোমরে ব্যথা করে'])
    assert.equal(health(t, 'new'), false, t);
  for (const t of ['পরে ব্যথা কমেছে, ধন্যবাদ', 'আরেকটা নিব মায়ের জন্য, মায়ের কোমর ব্যথা', 'দাম কত', 'কবে পাবো'])
    assert.equal(health(t), false, t);
});
