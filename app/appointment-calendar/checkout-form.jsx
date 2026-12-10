'use client';

import { useState } from 'react';

export default function CheckoutForm({ slots }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const slot = form.get('slot');
    setBusy(true);
    setMessage('Opening secure checkout…');
    try {
      const attemptKey = 'ld-consultation-attempt/' + slot;
      const attempt = sessionStorage.getItem(attemptKey) ?? crypto.randomUUID();
      sessionStorage.setItem(attemptKey, attempt);
      const response = await fetch('/api/checkout/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service: 'consultation', attempt, slot,
          name: form.get('name'), email: form.get('email'), privacy: form.has('privacy'),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      window.location.assign(result.url);
    } catch (error) {
      setBusy(false);
      setMessage(error.message || 'Checkout is temporarily unavailable.');
    }
  }

  return <form onSubmit={submit}>
    <fieldset disabled={busy}>
      <legend>Choose a one-hour appointment</legend>
      <label htmlFor="checkout-slot">Time in Central Time</label>
      <select id="checkout-slot" name="slot" required>
        <option value="">Choose a time</option>
        {slots.map(slot => <option key={slot.id} value={slot.id}>{slot.label}</option>)}
      </select>
      <label htmlFor="checkout-name">Full name</label>
      <input id="checkout-name" name="name" required maxLength={100} autoComplete="name" />
      <label htmlFor="checkout-email">Email</label>
      <input id="checkout-email" name="email" type="email" required maxLength={254} autoComplete="email" />
      <label className="check"><input name="privacy" type="checkbox" required /> I agree to be contacted about this appointment.</label>
      <button type="submit">Reserve and continue to $150 checkout</button>
    </fieldset>
    <p role="status">{message}</p>
  </form>;
}
