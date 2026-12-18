'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useMe } from '@/components/AppShell';
import { ErrorBox } from '@/components/ui';
import { api, post } from '@/lib/client/api';

interface AssistantMeta {
  role: string;
  scope: 'me' | 'team';
  prompts: string[];
  engine?: 'ollama' | 'retrieval';
  model?: string | null;
}

export default function AssistantPage() {
  const { me } = useMe();
  const [meta, setMeta] = useState<AssistantMeta | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [sources, setSources] = useState<{ id: string; title: string }[]>([]);
  const [engine, setEngine] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!me) return;
    api<AssistantMeta>('/api/assistant')
      .then((data) => {
        setMeta(data);
        setQuestion(data.prompts[0] ?? '');
      })
      .catch(setError);
  }, [me]);

  async function ask(e?: FormEvent, nextQuestion = question) {
    e?.preventDefault();
    setAsking(true);
    setError(null);
    try {
      const res = await post<{ answer: string; sources: { id: string; title: string }[]; engine?: string; model?: string | null }>('/api/assistant', { question: nextQuestion });
      setAnswer(res.answer);
      setSources(res.sources);
      setEngine(res.engine === 'ollama' ? `Ollama ${res.model ?? ''}`.trim() : 'Retrieval');
    } catch (err) {
      setError(err);
    } finally {
      setAsking(false);
    }
  }

  if (!me) return null;

  return (
    <>
      <div className="page-head">
        <h1>Financial Assistant</h1>
      </div>
      <ErrorBox error={error} />
      <section className="card ask-box">
        <h2>{meta?.scope === 'team' ? 'Company finance questions' : 'Personal finance questions'}</h2>
        <p className="muted small">
          {meta?.scope === 'team'
            ? 'Ask about company budgets, department spend, employee expenses, subscriptions, cash flow, forecasts and comparisons. Answers use Ledgerly records for your team only.'
            : 'Ask about your expenses, personal budgets, reimbursement status and spending patterns. Admins and owners can ask company-wide questions.'}
          {' '}
          Answers retrieve the Ledgerly records you are allowed to see, then a local Ollama model writes the response.
          {meta?.engine === 'ollama' && meta.model ? ` Using ${meta.model}.` : meta?.engine === 'retrieval' ? ' Start Ollama to generate the natural-language answer; until then a retrieval summary is shown.' : ''}
        </p>
        <div className="row" style={{ marginBottom: 12 }}>
          {(meta?.prompts ?? []).map((prompt) => (
            <button
              key={prompt}
              type="button"
              className="secondary"
              onClick={() => {
                setQuestion(prompt);
                void ask(undefined, prompt);
              }}
            >
              {prompt}
            </button>
          ))}
        </div>
        <form className="stack" onSubmit={(e) => ask(e)}>
          <textarea value={question} onChange={(e) => setQuestion(e.target.value)} />
          <div className="row">
            <button disabled={asking || !question.trim()}>{asking ? 'Retrieving records and asking Ollama…' : 'Ask'}</button>
          </div>
        </form>
        {answer && (
          <div style={{ marginTop: 12 }}>
            <div className="answer">{answer}</div>
            {sources.length > 0 && <p className="muted small" style={{ marginTop: 8 }}>{engine ? `${engine} · ` : ''}Sources: {sources.map((s) => s.title).join(' · ')}</p>}
          </div>
        )}
      </section>
    </>
  );
}
