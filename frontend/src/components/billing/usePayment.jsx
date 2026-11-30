// Hook that runs a payment: asks the backend for an order, opens Razorpay
// Checkout (or the test gateway), then sends the result back for verification.

import { useState } from 'react';
import { CreditCard, FlaskConical } from 'lucide-react';
import { useCheckoutMutation, useMockPayMutation, useQuoteCheckoutMutation, useVerifyPaymentMutation } from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { moneyExact } from '../../utils/format';
import { rupees } from '../../utils/plans';
import { Button } from '../ui';
import Modal from '../common/Modal';

// Razorpay's own script, loaded only when someone actually pays.
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

// start(selection) opens the payment window. With Razorpay keys on the server
// that's real Razorpay Checkout (UPI, cards, netbanking); without keys it's a
// clearly-labelled test window. Either way the server verifies the result.
export function usePayment({ onPaid } = {}) {
  const notify = useNotify();
  const [checkout, { isLoading: opening }] = useCheckoutMutation();
  const [quoteCheckout, { isLoading: openingQuote }] = useQuoteCheckoutMutation();
  const [verify, { isLoading: verifying }] = useVerifyPaymentMutation();
  const [mockPay] = useMockPayMutation();
  const [testOrder, setTestOrder] = useState(null);

  const finish = async (signed) => {
    const paid = await notify.run(verify(signed), (res) => `Payment received - invoice ${res.data.invoiceNumber}`);
    if (paid) onPaid?.(paid.data);
  };

  // start(selection) pays for a plan; start(null, { quoteId }) pays for an
  // accepted quote (Stage 10). The server sets the amount either way.
  const start = async (selection, { quoteId } = {}) => {
    const res = await notify.run(quoteId ? quoteCheckout(quoteId) : checkout(selection));
    if (!res) return;
    const order = res.data;
    // Same unpaid order as a moment ago (double click, second tab): say so,
    // so nobody thinks they are being asked to pay twice.
    if (order.reused) notify.success('Continuing your earlier payment - you will only be charged once.');

    if (order.provider === 'mock') {
      setTestOrder(order);
      return;
    }
    if (!(await loadRazorpay())) {
      notify.error('Could not load Razorpay. Check your internet connection and try again.');
      return;
    }
    const rzp = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: 'StockFlow',
      description: order.description,
      prefill: order.prefill,
      notes: { company: order.company },
      theme: { color: '#4f46e5' },
      handler: (r) => finish({ orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }),
    });
    rzp.on('payment.failed', (r) => notify.error(r.error?.description || 'Payment failed'));
    rzp.open();
  };

  const payTest = async () => {
    const signed = await notify.run(mockPay(testOrder.orderId));
    setTestOrder(null);
    if (signed) await finish(signed.data);
  };

  const modal = (
    <Modal
      open={Boolean(testOrder)}
      onClose={() => setTestOrder(null)}
      size="sm"
      title="Test payment"
      subtitle="Razorpay keys are not configured, so this is a simulated gateway."
      footer={(
        <>
          <Button variant="secondary" onClick={() => { setTestOrder(null); notify.error('Payment cancelled'); }}>Cancel</Button>
          <Button icon={CreditCard} loading={verifying} onClick={payTest}>Pay {moneyExact(rupees(testOrder?.amount))}</Button>
        </>
      )}
    >
      <div className="flex gap-3 text-sm text-slate-600">
        <span className="rounded-lg bg-sky-50 p-2 text-sky-600"><FlaskConical className="h-5 w-5" /></span>
        <div>
          <p className="font-medium text-slate-800">{testOrder?.description}</p>
          <p className="mt-1">No money moves. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server to take real UPI and card payments here.</p>
          <p className="mt-2 font-mono text-xs text-slate-400">{testOrder?.orderId}</p>
        </div>
      </div>
    </Modal>
  );

  return { start, modal, busy: opening || openingQuote || verifying };
}
