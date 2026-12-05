import { copy } from '../../../copy'
import type { AiPromptTrial } from '../../../lib/ai-prompts'
import ExplanationMarkdown from '../../v2/ExplanationMarkdown'

const text = copy.aiPrompts

export default function AiPromptTrialResult({ trial, title }: { trial: AiPromptTrial | null; title: string }) {
  const item = trial?.item
  return <section className="ai-prompt-round" aria-label={title}>
    <h4 className="font-semibold">{title}</h4>
    {!item ? <p className="mt-3 text-sm text-ink-secondary">{text.no_previous}</p> : <>
      <dl className="ai-prompt-metrics mt-3 text-sm">{[
        [text.model, item.pricing ? `${item.pricing.provider} · ${item.pricing.model}` : text.no_data],
        [text.time, item.duration_ms === null ? text.no_data : `${item.duration_ms} ms`],
        [text.tokens, item.usage ? `${item.usage.input_tokens} / ${item.usage.output_tokens}` : text.no_data],
        [text.cost, `¥${(item.cost_micro_cny / 1e6).toLocaleString('zh-CN', { maximumFractionDigits: 6 })} · ${copy.aiUsage.bases[item.cost_basis]}`],
        [text.prompt_hash, item.generation_context?.prompt_hash ?? text.no_data],
      ].map(([label, value]) => <div key={label}><dt className="text-ink-secondary">{label}</dt><dd>{value}</dd></div>)}</dl>
      {item.status === 'pending' ? <p role="status" className="mt-4 text-sm">{text.pending}</p> : item.status === 'failed' ? <p role="alert" className="tool-alert tool-alert--warning mt-4">{text.failed_refund}{item.error_code && <span className="mt-1 block">{copy.aiUsage.errors[item.error_code as keyof typeof copy.aiUsage.errors] ?? item.error_code}</span>}</p> : trial.text && <div className="ai-prompt-answer mt-4">{trial.task === 'schedule_explanation' ? <ExplanationMarkdown>{trial.text}</ExplanationMarkdown> : <pre tabIndex={0}>{JSON.stringify(trial.reply, null, 2)}</pre>}</div>}
    </>}
  </section>
}
