import { requirePermission } from '../auth/permissions';
import type { Member } from '../auth/session';
import { badRequest } from '../core/errors';
import { formatINR } from '../core/money';
import { log } from '../core/logger';
import {
  formatClaim,
  getEmployeeDetail,
  listEmployees,
  listSubscriptions,
  unnecessarySubscriptions,
} from './service';

interface RetrievedDoc {
  id: string;
  title: string;
  text: string;
}

function inr(paise: number) {
  return formatINR(paise);
}

function buildCorpus(member: Member): RetrievedDoc[] {
  const employees = listEmployees(member) as Record<string, unknown>[];
  const subscriptions = listSubscriptions(member);
  const docs: RetrievedDoc[] = [];

  docs.push({
    id: 'team-overview',
    title: 'Team overview',
    text: employees
      .map((e) => `${e.name} (${e.role}, ${e.department}, ${e.title}) pending ${e.pendingCount} claims worth ${inr(Number(e.pendingPaise))}, approved/reimbursed spend ${inr(Number(e.spentPaise))}, wallet ${inr(Number(e.walletPaise))}, subscriptions ${e.subscriptionCount}`)
      .join('\n'),
  });

  for (const row of employees) {
    const detail = getEmployeeDetail(member, Number(row.userId));
    const p = detail.profile;
    docs.push({
      id: `profile-${p.userId}`,
      title: `${p.name} profile`,
      text: [
        `${p.name} is a ${p.role} in ${p.department}, title ${p.title}, employee code ${p.employeeCode}.`,
        `Email ${p.email}. Phone ${p.phone || 'not recorded'}. Location ${p.location}. Manager ${p.managerName || 'not recorded'}.`,
        `Joined ${p.joinedAt}. Emergency contact ${p.emergencyContact || 'not recorded'}. Notes: ${p.notes || 'none'}.`,
        `Wallet balance ${inr(detail.walletPaise)}.`,
      ].join(' '),
    });
    docs.push({
      id: `claims-${p.userId}`,
      title: `${p.name} claims`,
      text: [
        `${p.name} has ${detail.counts.pending} pending, ${detail.counts.approved} approved, ${detail.counts.rejected} rejected, ${detail.counts.reimbursed} reimbursed, and ${detail.counts.draft} draft claims.`,
        `Pending: ${detail.pending.map(formatClaim).join('; ') || 'none'}.`,
        `Approved: ${detail.approved.map(formatClaim).join('; ') || 'none'}.`,
        `Rejected: ${detail.rejected.map((e) => `${formatClaim(e)}${e.decisionNote ? ` reason: ${e.decisionNote}` : ''}`).join('; ') || 'none'}.`,
        `Reimbursed: ${detail.reimbursed.map(formatClaim).join('; ') || 'none'}.`,
        `Full history: ${detail.expenses.map(formatClaim).join('; ') || 'none'}.`,
      ].join(' '),
    });
    docs.push({
      id: `patterns-${p.userId}`,
      title: `${p.name} spending patterns`,
      text: [
        `Category spend: ${detail.patterns.byCategory.map((c) => `${c.category} ${inr(c.totalPaise)} across ${c.count} claims`).join('; ') || 'none'}.`,
        `Monthly trend: ${detail.patterns.monthly.map((m) => `${m.month} ${inr(m.totalPaise)}`).join('; ')}.`,
        `Top merchants: ${detail.patterns.merchants.map((m) => `${m.merchant} ${inr(m.totalPaise)}`).join('; ') || 'none'}.`,
        `Budgets: ${detail.budgets.map((b) => `${(b as { category: string }).category} ${inr((b as { amountPaise: number }).amountPaise)}`).join('; ') || 'none'}.`,
      ].join(' '),
    });
    docs.push({
      id: `calendar-${p.userId}`,
      title: `${p.name} calendar items`,
      text: [
        `Recurring: ${detail.recurring.map((r) => `${(r as { merchant: string }).merchant} ${(r as { amount: number }).amount} ${(r as { currency: string }).currency} next ${(r as { nextRunOn: string }).nextRunOn}`).join('; ') || 'none'}.`,
        `Subscriptions: ${detail.subscriptions.map((s) => `${s.name} ${inr(s.costPaise)} ${s.billingCycle} renews ${s.renewalOn} (${s.status})`).join('; ') || 'none'}.`,
        `Recent reimbursements: ${detail.reimbursed.slice(0, 8).map((e) => `${e.merchant} ${inr(e.amountPaise)} paid ${e.reimbursedAt ?? e.spentOn}`).join('; ') || 'none'}.`,
      ].join(' '),
    });
  }

  docs.push({
    id: 'subscriptions',
    title: 'Subscriptions',
    text: subscriptions
      .map((s) => `${s.userName}: ${s.name} from ${s.vendor}, ${inr(s.costPaise)} ${s.billingCycle}, renews ${s.renewalOn}, status ${s.status}. ${s.notes}`)
      .join('\n') || 'No subscriptions recorded.',
  });

  const unused = unnecessarySubscriptions(member);
  docs.push({
    id: 'unused-subscriptions',
    title: 'Unnecessary subscriptions',
    text: unused.length
      ? unused.map((s) => `${s.userName} has unused ${s.name} (${s.vendor}) at ${inr(s.costPaise)} ${s.billingCycle}, renewal ${s.renewalOn}. ${s.notes}`).join('\n')
      : 'No subscriptions are currently marked unused.',
  });

  return docs;
}

function scoreDoc(question: string, doc: RetrievedDoc, names: string[]): number {
  const q = question.toLowerCase();
  let score = 0;
  const hay = `${doc.title} ${doc.text}`.toLowerCase();
  for (const token of q.split(/[^a-z0-9]+/).filter((t) => t.length > 2)) {
    if (hay.includes(token)) score += 2;
  }
  for (const name of names) {
    if (q.includes(name.toLowerCase()) && hay.includes(name.toLowerCase())) score += 8;
  }
  if (/pending|awaiting/.test(q) && /pending/.test(hay)) score += 4;
  if (/reject/.test(q) && /reject/.test(hay)) score += 4;
  if (/reimburs/.test(q) && /reimburs/.test(hay)) score += 4;
  if (/subscri/.test(q) && /subscri/.test(hay)) score += 5;
  if (/unused|unnecessary/.test(q) && /unused/.test(hay)) score += 6;
  if (/calendar|renew|upcoming|recurring/.test(q) && /calendar|renew|recurring/.test(hay)) score += 4;
  if (/budget|spend|pattern/.test(q) && /spend|budget|pattern/.test(hay)) score += 3;
  if (/everything|all employee|overview|company/.test(q) && doc.id === 'team-overview') score += 6;
  return score;
}

function localAnswer(question: string, docs: RetrievedDoc[], employees: { name: string; userId: number }[], member: Member): string {
  const q = question.toLowerCase();
  const mentioned = employees.filter((e) => q.includes(e.name.toLowerCase()) || q.includes(e.name.split(' ')[0].toLowerCase()));
  const lines: string[] = [];

  if (mentioned.length === 1) {
    const detail = getEmployeeDetail(member, mentioned[0].userId);
    const p = detail.profile;
    lines.push(`${p.name} is a ${p.role} at the company. Professionally, ${p.name} works as ${p.title} in ${p.department} (${p.employeeCode}), based in ${p.location}, reporting to ${p.managerName || 'no manager recorded'}. Personal contact details on file are email ${p.email}, phone ${p.phone || 'not recorded'}, and emergency contact ${p.emergencyContact || 'not recorded'}. ${p.name} joined on ${p.joinedAt.slice(0, 10)}.`);
    lines.push(`The wallet currently holds ${inr(detail.walletPaise)}. Claim totals are ${detail.counts.pending} pending, ${detail.counts.approved} approved, ${detail.counts.rejected} rejected, ${detail.counts.reimbursed} reimbursed, and ${detail.counts.draft} still in draft.`);
    lines.push(`Pending claims: ${detail.pending.length ? detail.pending.map(formatClaim).join('; ') : 'there are no pending claims'}.`);
    lines.push(`Approved claims waiting for reimbursement: ${detail.approved.length ? detail.approved.map(formatClaim).join('; ') : 'none'}.`);
    lines.push(`Rejected claims: ${detail.rejected.length ? detail.rejected.map((e) => `${formatClaim(e)}${e.decisionNote ? ` because ${e.decisionNote}` : ''}`).join('; ') : 'none'}.`);
    lines.push(`Reimbursed claims: ${detail.reimbursed.length ? detail.reimbursed.slice(0, 12).map(formatClaim).join('; ') : 'none'}.`);
    lines.push(`Spending pattern by category: ${detail.patterns.byCategory.map((c) => `${c.category} ${inr(c.totalPaise)}`).join(', ') || 'no approved spend yet'}. Six-month totals: ${detail.patterns.monthly.map((m) => `${m.month} ${inr(m.totalPaise)}`).join(', ')}.`);
    lines.push(`Assigned subscriptions: ${detail.subscriptions.length ? detail.subscriptions.map((s) => `${s.name} (${s.vendor}) costs ${inr(s.costPaise)} ${s.billingCycle}, renews on ${s.renewalOn}, status ${s.status}`).join('; ') : 'none'}.`);
    lines.push(`Upcoming recurring payments: ${detail.recurring.length ? detail.recurring.map((r) => `${(r as { merchant: string }).merchant} ${(r as { amount: number }).amount} ${(r as { currency: string }).currency} on ${(r as { nextRunOn: string }).nextRunOn}`).join('; ') : 'none'}.`);
    return lines.join('\n\n');
  }

  const wantsOverview = /overview|everything|every employee|all employee|each employee|company/.test(q);
  if (!wantsOverview && /unused|unnecessary|subscription/.test(q)) {
    const subs = listSubscriptions(member);
    const unused = unnecessarySubscriptions(member);
    lines.push(`The team currently tracks ${subs.length} subscriptions. ${unused.length} ${unused.length === 1 ? 'is' : 'are'} marked unused and should be reviewed.`);
    lines.push(subs.map((s) => `${s.userName} is assigned ${s.name} from ${s.vendor} at ${inr(s.costPaise)} per ${s.billingCycle} cycle. The next renewal is ${s.renewalOn} and the status is ${s.status}. ${s.notes}`).join('\n'));
    if (unused.length) lines.push(`Unnecessary or unused items: ${unused.map((s) => `${s.name} for ${s.userName} at ${inr(s.costPaise)}`).join('; ')}.`);
    return lines.join('\n\n');
  }

  if (wantsOverview) {
    const employees = listEmployees(member) as { userId: number; name: string }[];
    lines.push(`Here is a detailed readout of every employee’s financial activity for “${question.trim()}”.`);
    for (const row of employees) {
      const detail = getEmployeeDetail(member, row.userId);
      const p = detail.profile;
      lines.push(`${p.name} (${p.role}, ${p.title}, ${p.department}, ${p.location}). Wallet ${inr(detail.walletPaise)}. Claims: ${detail.counts.pending} pending, ${detail.counts.approved} approved, ${detail.counts.rejected} rejected, ${detail.counts.reimbursed} reimbursed. Pending: ${detail.pending.map(formatClaim).join('; ') || 'none'}. Rejected: ${detail.rejected.map((e) => `${formatClaim(e)}${e.decisionNote ? ` because ${e.decisionNote}` : ''}`).join('; ') || 'none'}. Reimbursed recently: ${detail.reimbursed.slice(0, 5).map(formatClaim).join('; ') || 'none'}. Spend by category: ${detail.patterns.byCategory.map((c) => `${c.category} ${inr(c.totalPaise)}`).join(', ') || 'none'}. Subscriptions: ${detail.subscriptions.map((s) => `${s.name} ${inr(s.costPaise)} ${s.billingCycle} renews ${s.renewalOn} (${s.status})`).join('; ') || 'none'}. Recurring: ${detail.recurring.map((r) => `${(r as { merchant: string }).merchant} next ${(r as { nextRunOn: string }).nextRunOn}`).join('; ') || 'none'}.`);
    }
    const unused = unnecessarySubscriptions(member);
    lines.push(unused.length ? `Unused subscriptions to review: ${unused.map((s) => `${s.name} for ${s.userName} at ${inr(s.costPaise)}, renewal ${s.renewalOn}`).join('; ')}.` : 'No subscriptions are currently marked unused.');
    return lines.join('\n\n');
  }

  const top = docs.slice(0, 6);
  lines.push(`Here is a detailed readout of the employee financial records that match “${question.trim()}”.`);
  for (const doc of top) {
    lines.push(`${doc.title}. ${doc.text}`);
  }
  return lines.join('\n\n');
}

async function answerWithModel(question: string, docs: RetrievedDoc[]): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const context = docs.map((d) => `## ${d.title}\n${d.text}`).join('\n\n');
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: 'You are Ledgerly, an owner-facing employee finance assistant. Answer only from the retrieved company records. Write a detailed natural-language response with names, amounts, dates, statuses, subscriptions, and calendar items. If a fact is not in the records, say it is not recorded.',
        },
        { role: 'user', content: `Question: ${question}\n\nRetrieved records:\n${context}` },
      ],
    }),
  });
  if (!res.ok) {
    log.warn('employee ask model failed', { status: res.status });
    return null;
  }
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return body.choices?.[0]?.message?.content?.trim() || null;
}

export async function askEmployees(member: Member, question: string) {
  requirePermission(member, 'employees.view');
  const q = question.trim();
  if (q.length < 3) throw badRequest('Ask a more specific question');
  const employees = (listEmployees(member) as { userId: number; name: string }[]).map((e) => ({ userId: e.userId, name: e.name }));
  const corpus = buildCorpus(member);
  const ranked = corpus
    .map((doc) => ({ doc, score: scoreDoc(q, doc, employees.map((e) => e.name)) }))
    .sort((a, b) => b.score - a.score);
  const retrieved = ranked.filter((r) => r.score > 0).slice(0, 8).map((r) => r.doc);
  const docs = retrieved.length ? retrieved : corpus.slice(0, 5);
  const model = await answerWithModel(q, docs).catch((err) => {
    log.warn('employee ask model error', { err: String(err) });
    return null;
  });
  return {
    question: q,
    answer: model ?? localAnswer(q, docs, employees, member),
    sources: docs.map((d) => ({ id: d.id, title: d.title })),
    engine: model ? 'openai' : 'retrieval',
  };
}
