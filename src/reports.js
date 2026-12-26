// What happened in the last days, for the report tab. Practice and test chats never count.
import { missingFields } from './catalog.js';
import { getReportRows, listAnswers, listProducts, shopForPage } from './db.js';

const DAYS = [7, 30, 90];
// Days as the shop sees them, wherever the server is.
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: process.env.SHOP_TZ || 'Asia/Dhaka' });

// The step an unfinished order is waiting at.
function stepOf(order, products) {
  const missing = missingFields(order, shopForPage(order.page_id), products);
  if (missing.includes('items')) return 'items';
  if (missing.includes('size') || missing.includes('color')) return 'variant';
  if (order.items.some((i) => i.qty_ok === false)) return 'qty';
  return missing.length ? 'details' : 'confirm';
}
const STEPS = ['items', 'variant', 'qty', 'details', 'confirm'];

export function buildReport(wanted) {
  const days = DAYS.includes(Number(wanted)) ? Number(wanted) : DAYS[0];
  const dates = Array.from({ length: days }, (_, i) => dayOf(Date.now() - (days - 1 - i) * 86_400_000));
  const { customers, replies, confirmed, drafts, questions } = getReportRows(new Date(Date.now() - days * 86_400_000).toISOString());

  const perDay = new Map(dates.map((date) => [date, { date, orders: 0, sales: 0 }]));
  const sold = new Map();
  let sales = 0;
  for (const o of confirmed) {
    sales += o.total || 0;
    const day = perDay.get(dayOf(o.confirmed_at));
    if (day) { day.orders++; day.sales += o.total || 0; }
    for (const [id, items] of Map.groupBy(o.items, (i) => i.product_id)) {
      const row = sold.get(id) || { name: items[0].name, pieces: 0, orders: 0 };
      row.pieces += items.reduce((n, i) => n + i.qty, 0);
      row.orders++;
      sold.set(id, row);
    }
  }
  const products = listProducts();
  const stops = drafts.map((d) => stepOf(d, products));
  return {
    days, customers, replies, sales,
    orders: confirmed.length,
    average: confirmed.length ? Math.round(sales / confirmed.length) : 0,
    daily: [...perDay.values()],
    products: [...sold.values()].sort((a, b) => b.pieces - a.pieces).slice(0, 8),
    unfinished: STEPS.map((step) => ({ step, count: stops.filter((s) => s === step).length })).filter((s) => s.count),
    questions: questions.map((q) => ({ mid: q.mid, id: q.conversation_id, name: q.customer_name, at: q.created_time, text: q.text.replace(/^❓[^:]*:?\s*/, '') })),
    answers: listAnswers(),
  };
}
