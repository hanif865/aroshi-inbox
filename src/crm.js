// SafeCommerce CRM order integration — create/update orders from the inbox.
// Replaces the n8n "Dizara — Save/Update Order" sub-workflow.
import { getCrmSettingsRaw, getLeadByConversation, getConversation, setLeadCrmResult } from './db.js';

// Build the inbound-order request body from a lead + its conversation.
function buildOrderBody(lead, conv, cfg, { includeOrderId = false } = {}) {
  const qty = Math.max(1, Number(lead.qty) || 1);
  const unitPrice = Number(lead.unit_price) || Number(cfg.unit_price) || 350;
  const source =
    (conv && (conv.ad_source || conv.ad_title)) ||
    lead.ad_source ||
    cfg.default_source ||
    'messenger';
  const body = {
    customerName: lead.customer_name || '',
    phone: lead.phone || '',
    address: lead.address || '',
    size: lead.size || '',
    color: lead.color || '',
    source: String(source || 'messenger'),
    channel: lead.channel || 'messenger',
    contactRef: lead.customer_id || '',
    note: lead.note || 'Inbox order',
    items: [
      {
        code: cfg.product_code || 'beltv1',
        name: cfg.product_name || 'Slimming Belt',
        unitPrice,
        qty,
      },
    ],
  };
  if (includeOrderId && lead.order_id) body.orderId = lead.order_id;
  return body;
}

async function postOrder(cfg, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.store_id) headers['X-Store-Id'] = cfg.store_id;
  if (cfg.api_key) headers[cfg.auth_header || 'Authorization'] = cfg.api_key;

  const res = await fetch(cfg.api_url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error || data.ok === false) {
    const msg = (data && (data.error || data.message)) || `CRM ${res.status}`;
    const err = new Error(msg);
    err.detail = data;
    throw err;
  }
  return data;
}

// Push one lead to the CRM. Creates a new order, or updates it when order_id exists
// (or force a create regardless). Returns { ok, action, orderId, amount }.
export async function syncLeadToCrm(convId, { force = false } = {}) {
  const cfg = getCrmSettingsRaw();
  if (!cfg.enabled) return { ok: false, skipped: 'crm_disabled' };
  if (!cfg.api_url || !cfg.api_key) return { ok: false, skipped: 'crm_unconfigured' };

  const lead = getLeadByConversation(convId);
  if (!lead) return { ok: false, skipped: 'no_lead' };
  if (!lead.phone || !String(lead.phone).trim()) return { ok: false, skipped: 'no_phone' };

  const conv = getConversation(convId);
  const isUpdate = !force && !!lead.order_id;
  const body = buildOrderBody(lead, conv, cfg, { includeOrderId: isUpdate });

  const data = await postOrder(cfg, body);
  const orderId = String(data.orderId || lead.order_id || '');
  setLeadCrmResult(convId, {
    order_id: orderId,
    crm_status: data.status || (isUpdate ? 'updated' : 'created'),
    crm_amount: data.amount != null ? Number(data.amount) : null,
  });
  return { ok: true, action: isUpdate ? 'updated' : 'created', orderId, amount: data.amount };
}

// Auto-rule: when enabled + auto_create is on and the lead has BOTH phone and
// address but no CRM order yet, create the order. Safe to call often; never throws.
export async function maybeAutoSyncLead(convId) {
  try {
    const cfg = getCrmSettingsRaw();
    if (!cfg.enabled || !cfg.auto_create) return;
    const lead = getLeadByConversation(convId);
    if (!lead) return;
    if (lead.order_id) return; // already captured
    const hasPhone = !!(lead.phone && String(lead.phone).trim());
    const hasAddress = !!(lead.address && String(lead.address).trim());
    if (!hasPhone || !hasAddress) return;
    const r = await syncLeadToCrm(convId, { force: true });
    if (r.ok) {
      console.log(`[crm] auto-created order ${r.orderId} for conversation ${convId}`);
    }
  } catch (e) {
    console.error(`[crm] auto-sync error for ${convId}:`, e.message);
  }
}
