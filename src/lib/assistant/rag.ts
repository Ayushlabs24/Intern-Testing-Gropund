import type { Member } from '../auth/session';
import { formatINR } from '../core/money';
import { embedTexts } from './ollama';
import { departmentBudgetView, type FinanceSnapshot } from './snapshot';

export interface RagDoc {
  id: string;
  title: string;
  text: string;
  pinned?: boolean;
}

const inr = (paise: number) => formatINR(paise);

function tokens(text: string) {
  return text.toLowerCase().split(/[^a-z0-9₹]+/).filter((t) => t.length > 2);
}

function lexicalScore(question: string, doc: RagDoc) {
  const q = question.toLowerCase();
  const hay = `${doc.title} ${doc.text}`.toLowerCase();
  let score = 0;
  for (const token of tokens(q)) if (hay.includes(token)) score += 2;
  if (/budget|exceed|remain|overrun/.test(q) && doc.id === 'budgets') score += 8;
  if (/categor/.test(q) && doc.id === 'categories') score += 8;
  if (/department|marketing|engineering|design|finance|leadership/.test(q) && (doc.id === 'departments' || doc.id.startsWith('dept-'))) score += 8;
  if (/subscri|unused|unnecessary/.test(q) && doc.id === 'subscriptions') score += 8;
  if (/cash|wallet|forecast|upcoming/.test(q) && (doc.id === 'cashflow' || doc.id === 'forecast')) score += 7;
  if (/unusual|spike|anomal|pattern/.test(q) && doc.id === 'unusual') score += 7;
  if (/reimburs|pending|status|approv/.test(q) && (doc.id === 'status' || doc.id === 'claims')) score += 7;
  if (/compar|last month|previous|trend/.test(q) && (doc.id === 'trend' || doc.id === 'spend')) score += 6;
  if (/spent|spend|month/.test(q) && (doc.id === 'spend' || doc.id === 'claims')) score += 5;
  if (/recommend|should i|what next/.test(q) && doc.id === 'recommendations') score += 6;
  return score;
}

function cosine(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

function recommendations(s: FinanceSnapshot): string[] {
  const recs: string[] = [];
  const over = s.budgets.filter((b) => b.state === 'over');
  const watch = s.budgets.filter((b) => b.state === 'warning');
  if (over.length) recs.push(`Pause or review spend in ${over.map((b) => `${b.user_name ?? 'team'} ${b.category}`).join(', ')} because those budgets are already over the limit.`);
  if (watch.length) recs.push(`Watch ${watch.map((b) => `${b.user_name ?? 'team'} ${b.category}`).join(', ')}; they are at or above 80% of the monthly budget.`);
  if (s.pendingCount) recs.push(`${s.pendingCount} claim(s) worth ${inr(s.pendingPaise)} are still waiting for approval and will add to committed spend if approved.`);
  const unused = s.subscriptions.filter((sub) => sub.status === 'unused');
  if (unused.length) recs.push(`Review unused subscriptions: ${unused.map((sub) => `${sub.name} for ${sub.userName} at ${inr(sub.costPaise)}`).join('; ')}.`);
  if (s.unusual.length) {
    recs.push(s.scope === 'team'
      ? 'Look at the unusual claims and category jumps before approving more spend in those areas.'
      : 'Review the unusual claims and category jumps before submitting more spend in those areas.');
  }
  if (!recs.length) recs.push('Spend is within the visible budgets. Keep submitting complete claims and check recurring items before they run.');
  return recs;
}

export function buildCorpus(snapshot: FinanceSnapshot, member: Member): RagDoc[] {
  const delta = snapshot.spendPaise - snapshot.previousSpendPaise;
  const docs: RagDoc[] = [
    {
      id: 'scope',
      title: 'Access scope',
      pinned: true,
      text: [
        `The signed-in user is ${member.name}, role ${member.role}.`,
        snapshot.scope === 'team'
          ? 'This retrieval set contains company figures for the signed-in team only.'
          : 'This retrieval set contains personal figures only. Company-wide totals, other employees, departments and subscriptions are not available.',
        'Another team\'s records are never included.',
      ].join(' '),
    },
    {
      id: 'facts',
      title: 'Grounded figures',
      pinned: true,
      text: [
        `Month ${snapshot.month}. Previous month ${snapshot.previousMonth}.`,
        `${snapshot.scope === 'team' ? 'Company' : 'Personal'} approved or reimbursed spend ${inr(snapshot.spendPaise)} across ${snapshot.spendCount} claims.`,
        `Previous month spend ${inr(snapshot.previousSpendPaise)}. Difference ${delta >= 0 ? '+' : '-'}${inr(Math.abs(delta))}.`,
        `Pending claims ${snapshot.pendingCount} worth ${inr(snapshot.pendingPaise)}.`,
        snapshot.topCategory ? `Top category ${snapshot.topCategory.category} at ${inr(snapshot.topCategory.totalPaise)}.` : 'No top category this month.',
        `Wallet balance ${inr(snapshot.walletPaise)}.`,
        `Forecast about ${inr(snapshot.forecastPaise)}, including upcoming ${inr(snapshot.upcomingPaise)}.`,
      ].join(' '),
    },
    ...snapshot.sections.map((section) => ({ id: section.id, title: section.title, text: section.text })),
    {
      id: 'recommendations',
      title: 'Recommendations',
      text: recommendations(snapshot).join(' '),
    },
  ];

  if (snapshot.scope === 'team') {
    const names = snapshot.departments.map((d) => d.department);
    docs.push({
      id: 'department-directory',
      title: 'Department directory',
      text: names.length
        ? `Recorded departments are ${names.join(', ')}. Ledgerly stores monthly budgets by category for the team or a person, not as a separate department ledger. If a department is not listed, it is not on file.`
        : 'No departments are recorded.',
    });
    for (const dept of snapshot.departments) {
      const view = departmentBudgetView(snapshot, dept.department);
      docs.push({
        id: `dept-${dept.department.toLowerCase()}`,
        title: `${dept.department} department`,
        text: [
          `${dept.department} spent ${inr(dept.totalPaise)} across ${dept.count} approved or reimbursed claims. People: ${dept.people.join(', ')}.`,
          view?.personal.length
            ? `Personal budgets: ${view.personal.map((b) => `${b.user_name} ${b.category} remaining ${inr(b.remainingPaise)} of ${inr(b.amount_paise)}`).join('; ')}.`
            : `${dept.department} has no person-level budgets.`,
          `Team category budgets remaining: ${snapshot.budgets.filter((b) => b.user_id === null).map((b) => `${b.category} ${inr(b.remainingPaise)} of ${inr(b.amount_paise)}`).join('; ') || 'none'}.`,
        ].join(' '),
      });
    }
  } else {
    docs.push({
      id: 'company-blocked',
      title: 'Company totals',
      text: 'Company-wide category totals, department budgets, employee expenses, subscriptions and company cash flow are available to admins and owners only.',
    });
  }

  return docs;
}

export async function retrieveDocs(question: string, docs: RagDoc[], limit = 8): Promise<RagDoc[]> {
  const lexical = docs.map((doc) => ({ doc, lex: lexicalScore(question, doc) }));
  const maxLex = Math.max(1, ...lexical.map((row) => row.lex));
  const vectors = await embedTexts([question, ...docs.map((doc) => `${doc.title}\n${doc.text}`)]);
  const ranked = lexical.map((row, index) => {
    const semantic = vectors ? (cosine(vectors[0], vectors[index + 1]) + 1) / 2 : 0;
    const score = vectors ? 0.45 * (row.lex / maxLex) + 0.55 * semantic : row.lex;
    return { doc: row.doc, score };
  });

  const picked = new Map<string, RagDoc>();
  for (const doc of docs.filter((d) => d.pinned)) picked.set(doc.id, doc);
  for (const row of ranked.sort((a, b) => b.score - a.score)) {
    if (picked.size >= limit + docs.filter((d) => d.pinned).length) break;
    if (row.score > 0 || picked.size < 4) picked.set(row.doc.id, row.doc);
  }
  return [...picked.values()];
}

export function formatContext(docs: RagDoc[]) {
  return docs.map((doc) => `## ${doc.title}\n${doc.text}`).join('\n\n');
}
