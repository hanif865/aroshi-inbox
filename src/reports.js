// What happened in the last days, for the report tab. Practice and test chats never count.
import { missingFields, orderStage } from './catalog.js';
import { getReportRows, listAnswers, listProducts, shopForPage } from './db.js';

const DAYS = [7, 30, 90];
// Days as the shop sees them, wherever the server is.
const TZ = process.env.SHOP_TZ || 'Asia/Dhaka';
export const dayOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
// The moment a day begins there. `wall` is that clock read as if it were UTC.
export function startOf(date) {
  const utc = Date.parse(date + 'T00:00:00Z');
  const wall = Date.parse(new Date(utc).toLocaleString('sv-SE', { timeZone: TZ }).replace(' ', 'T') + 'Z');
  return new Date(utc - (wall - utc)).toISOString();
}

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
  const { customers, replies, drafts, questions, ...rows } = getReportRows(startOf(dates[0]));
  // The customer's row follows their newest order; cancelling happens there or in the CRM.
  const confirmed = rows.confirmed.filter((o) => !(o.newest && (o.lead_status === 'cancelled' || orderStage(o.crm_status) === 'cancelled')));

  const perDay = new Map(dates.map((date) => [date, { date, orders: 0, sales: 0 }]));
  const sold = new Map();
  let sales = 0;
  for (const o of confirmed) {
    sales += o.total || 0;
    const day = perDay.get(dayOf(o.confirmed_at));
    if (day) { day.orders++; day.sales += o.total || 0; }
    for (const i of o.items) {
      const row = sold.get(i.product_id) || { name: i.name, pieces: 0, in: new Set() };
      row.pieces += i.qty;
      row.in.add(o.id);
      sold.set(i.product_id, row);
    }
  }
  const products = listProducts();
  const stops = drafts.map((d) => stepOf(d, products));
  return {
    days, customers, replies, sales,
    orders: confirmed.length,
    average: confirmed.length ? Math.round(sales / confirmed.length) : 0,
    daily: [...perDay.values()],
    products: [...sold.values()].sort((a, b) => b.pieces - a.pieces).slice(0, 8).map(({ in: orders, ...p }) => ({ ...p, orders: orders.size })),
    unfinished: STEPS.map((step) => ({ step, count: stops.filter((s) => s === step).length })).filter((s) => s.count),
    questions: questions.map((q) => ({ mid: q.mid, id: q.conversation_id, name: q.customer_name, at: q.created_time, text: q.text.replace(/^❓[^:]*:?\s*/, '') })),
    answers: listAnswers(),
  };
}
