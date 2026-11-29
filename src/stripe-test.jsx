import { useEffect, useState } from 'react'
import { ArrowRight, CreditCard } from 'lucide-react'
import { errorText, json, request } from './model.js'
import { Field, Mark, Panel } from './ui.jsx'

export function StripeTestPanel({ notify }) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [checkout, setCheckout] = useState('')

  async function start(event) {
    event.preventDefault()
    setBusy(true)
    setCheckout('')
    try {
      const { url } = await (await request('/api/stripe/test/checkout', json({ key }))).json()
      setKey('')
      setCheckout(url)
    } catch (error) { notify(errorText(error), true) }
    finally { setBusy(false) }
  }

  return <Panel title="Stripe sandbox checkout" icon={CreditCard}>
    <form className="panel-body stack" onSubmit={start}>
      <p className="subtle">Run a $1 simulated donation through Stripe Checkout and verify the resulting audience entry. Stripe test mode does not move funds.</p>
      <Field label="Stripe sandbox API key"><input required type="password" value={key} onChange={event => setKey(event.target.value)} autoComplete="off" placeholder="Stripe test mode key"/></Field>
      <button disabled={busy} className="primary"><CreditCard size={17}/> {busy ? 'Creating checkout…' : 'Create test checkout'}</button>
      {checkout && <button type="button" onClick={() => {
        if (window.signalDesktop) window.signalDesktop.openCheckout(checkout)
        else window.open(checkout, '_blank', 'noopener,noreferrer')
      }}><ArrowRight size={16}/> Open Stripe test checkout</button>}
    </form>
  </Panel>
}

export function StripeTestReturn() {
  const [state, setState] = useState({ label: 'Confirming sandbox donation…' })
  useEffect(() => {
    const query = new URLSearchParams(location.search)
    if (query.has('canceled')) { setState({ label: 'Test checkout canceled' }); return }
    request('/api/stripe/test/confirm', json({ id: query.get('session_id') })).then(response => response.json()).then(({ event }) => {
      setState({ label: 'Test donation confirmed', amount: event.amount })
    }).catch(error => setState({ label: 'Test donation unavailable', detail: errorText(error) }))
  }, [])
  return <div className="guest-page"><div className="brand"><Mark/><span>Signal Foundry Studio</span></div><section className="guest-card">
    <h1>{state.label}</h1>
    {state.amount && <p>{state.amount} · Stripe sandbox. The verified payment is in the audience queue.</p>}
    {state.detail && <p role="alert">{state.detail}</p>}
    <a className="button" href="/#audience">Open audience queue <ArrowRight size={17}/></a>
  </section></div>
}
