// API calls for plans, quotes, checkout, plan changes and the owner's Platform page.

import { api } from '../../services/api';

// Everything that changes the subscription also changes /auth/me (modules,
// limits, banners), so those mutations invalidate 'Me' too.
const AFTER_CHANGE = ['Billing', 'Me', 'Platform'];

export const billingApi = api.injectEndpoints({
  endpoints: (build) => ({
    catalog: build.query({ query: () => '/billing/catalog' }),
    subscription: build.query({ query: () => '/billing/subscription', providesTags: ['Billing'] }),
    quote: build.mutation({ query: (selection) => ({ url: '/billing/quote', method: 'POST', body: { selection } }) }),
    checkout: build.mutation({ query: (selection) => ({ url: '/billing/checkout', method: 'POST', body: { selection } }) }),
    verifyPayment: build.mutation({
      query: (body) => ({ url: '/billing/verify', method: 'POST', body }),
      invalidatesTags: AFTER_CHANGE,
    }),
    mockPay: build.mutation({ query: (orderId) => ({ url: '/billing/mock/pay', method: 'POST', body: { orderId } }) }),
    changePlan: build.mutation({
      query: (selection) => ({ url: '/billing/change', method: 'POST', body: { selection } }),
      invalidatesTags: AFTER_CHANGE,
    }),
    cancelChange: build.mutation({ query: () => ({ url: '/billing/change', method: 'DELETE' }), invalidatesTags: AFTER_CHANGE }),
    billingInvoice: build.query({ query: (id) => `/billing/invoices/${id}` }),

    platformSummary: build.query({ query: () => '/platform/summary', providesTags: ['Platform'] }),
    platformTenants: build.query({ query: () => '/platform/tenants', providesTags: ['Platform'] }),
    platformPayments: build.query({ query: () => '/platform/payments', providesTags: ['Platform'] }),
    createCompany: build.mutation({
      query: (body) => ({ url: '/platform/tenants', method: 'POST', body }),
      invalidatesTags: ['Platform'],
    }),
    recordPayment: build.mutation({
      query: ({ id, ...body }) => ({ url: `/platform/tenants/${id}/payments`, method: 'POST', body }),
      invalidatesTags: AFTER_CHANGE,
    }),
    extendTrial: build.mutation({
      query: ({ id, days }) => ({ url: `/platform/tenants/${id}/extend-trial`, method: 'POST', body: { days } }),
      invalidatesTags: ['Platform'],
    }),
    setTenantActive: build.mutation({
      query: ({ id, active }) => ({ url: `/platform/tenants/${id}`, method: 'PATCH', body: { active } }),
      invalidatesTags: ['Platform'],
    }),

    // Reminders and emails to customers
    platformEmails: build.query({ query: () => '/platform/emails', providesTags: ['Platform'] }),
    platformAuditLogs: build.query({ query: (params = {}) => ({ url: '/platform/audit-logs', params }), providesTags: ['Platform'] }),
    sendReminder: build.mutation({
      query: (id) => ({ url: `/platform/tenants/${id}/remind`, method: 'POST' }),
      invalidatesTags: ['Platform'],
    }),
    runReminders: build.mutation({ query: () => ({ url: '/platform/reminders/run', method: 'POST' }), invalidatesTags: ['Platform'] }),
    sendTestEmail: build.mutation({
      query: (to) => ({ url: '/platform/emails/test', method: 'POST', body: { to } }),
      invalidatesTags: ['Platform'],
    }),

    // ---- Stage 10: quotes, history, price book, contracts, health ---------
    myQuotes: build.query({ query: (params = {}) => ({ url: '/billing/quotes', params }), providesTags: ['Billing'] }),
    myQuote: build.query({ query: (id) => `/billing/quotes/${id}`, providesTags: ['Billing'] }),
    requestQuote: build.mutation({ query: (body) => ({ url: '/billing/quotes', method: 'POST', body }), invalidatesTags: ['Billing', 'Platform'] }),
    acceptQuote: build.mutation({ query: (id) => ({ url: `/billing/quotes/${id}/accept`, method: 'POST' }), invalidatesTags: ['Billing', 'Platform'] }),
    declineQuote: build.mutation({ query: ({ id, reason }) => ({ url: `/billing/quotes/${id}/decline`, method: 'POST', body: { reason } }), invalidatesTags: ['Billing', 'Platform'] }),
    withdrawQuote: build.mutation({ query: (id) => ({ url: `/billing/quotes/${id}/withdraw`, method: 'POST' }), invalidatesTags: ['Billing', 'Platform'] }),
    // A refusal (already active, expired) means our quote list is out of date:
    // reload it so the Pay button goes away.
    quoteCheckout: build.mutation({
      query: (id) => ({ url: `/billing/quotes/${id}/checkout`, method: 'POST' }),
      invalidatesTags: (result, error) => (error && [409, 400].includes(error.status) ? ['Billing'] : []),
    }),
    billingHistory: build.query({ query: (params = {}) => ({ url: '/billing/history', params }), providesTags: ['Billing'] }),

    platformTenant: build.query({ query: (id) => `/platform/tenants/${id}`, providesTags: ['Platform'] }),
    platformTenantHistory: build.query({ query: ({ id, ...params }) => ({ url: `/platform/tenants/${id}/history`, params }), providesTags: ['Platform'] }),
    updateContract: build.mutation({ query: ({ id, ...body }) => ({ url: `/platform/tenants/${id}/contract`, method: 'PATCH', body }), invalidatesTags: AFTER_CHANGE }),
    endContract: build.mutation({ query: ({ id, reason }) => ({ url: `/platform/tenants/${id}/contract/end`, method: 'POST', body: { reason } }), invalidatesTags: AFTER_CHANGE }),
    platformQuotes: build.query({ query: (params = {}) => ({ url: '/platform/quotes', params }), providesTags: ['Platform'] }),
    createQuoteFor: build.mutation({ query: ({ tenantId, ...body }) => ({ url: `/platform/tenants/${tenantId}/quotes`, method: 'POST', body }), invalidatesTags: ['Platform', 'Billing'] }),
    sendQuote: build.mutation({ query: ({ id, ...body }) => ({ url: `/platform/quotes/${id}/quote`, method: 'POST', body }), invalidatesTags: ['Platform', 'Billing'] }),
    closeQuote: build.mutation({ query: ({ id, reason }) => ({ url: `/platform/quotes/${id}/close`, method: 'POST', body: { reason } }), invalidatesTags: ['Platform', 'Billing'] }),
    recordQuotePayment: build.mutation({ query: ({ id, ...body }) => ({ url: `/platform/quotes/${id}/payments`, method: 'POST', body }), invalidatesTags: AFTER_CHANGE }),
    activateQuote: build.mutation({ query: ({ id, note }) => ({ url: `/platform/quotes/${id}/activate`, method: 'POST', body: { note } }), invalidatesTags: AFTER_CHANGE }),
    priceBooks: build.query({ query: () => '/platform/price-books', providesTags: ['Platform'] }),
    priceBookVersion: build.query({ query: (version) => `/platform/price-books/${version}`, providesTags: ['Platform'] }),
    createPriceBookDraft: build.mutation({ query: (body = {}) => ({ url: '/platform/price-books', method: 'POST', body }), invalidatesTags: ['Platform'] }),
    updatePriceBook: build.mutation({ query: ({ version, ...body }) => ({ url: `/platform/price-books/${version}`, method: 'PATCH', body }), invalidatesTags: ['Platform'] }),
    discardPriceBook: build.mutation({ query: (version) => ({ url: `/platform/price-books/${version}`, method: 'DELETE' }), invalidatesTags: ['Platform'] }),
    publishPriceBook: build.mutation({ query: ({ version, effectiveFrom }) => ({ url: `/platform/price-books/${version}/publish`, method: 'POST', body: effectiveFrom ? { effectiveFrom } : {} }), invalidatesTags: ['Platform', 'Billing'] }),
    integrationHealth: build.query({ query: () => '/platform/integrations/health', providesTags: ['Platform'] }),
  }),
});

export const {
  useCatalogQuery, useSubscriptionQuery, useQuoteMutation, useCheckoutMutation, useVerifyPaymentMutation, useMockPayMutation,
  useChangePlanMutation, useCancelChangeMutation, useBillingInvoiceQuery,
  usePlatformSummaryQuery, usePlatformTenantsQuery, usePlatformPaymentsQuery, useRecordPaymentMutation, useCreateCompanyMutation,
  useExtendTrialMutation, useSetTenantActiveMutation,
  usePlatformEmailsQuery, usePlatformAuditLogsQuery, useSendReminderMutation, useRunRemindersMutation, useSendTestEmailMutation,
  useMyQuotesQuery, useMyQuoteQuery, useRequestQuoteMutation, useAcceptQuoteMutation, useDeclineQuoteMutation, useWithdrawQuoteMutation,
  useQuoteCheckoutMutation, useBillingHistoryQuery,
  usePlatformTenantQuery, usePlatformTenantHistoryQuery, useUpdateContractMutation, useEndContractMutation, usePlatformQuotesQuery,
  useCreateQuoteForMutation, useSendQuoteMutation, useCloseQuoteMutation, useRecordQuotePaymentMutation, useActivateQuoteMutation,
  usePriceBooksQuery, usePriceBookVersionQuery, useCreatePriceBookDraftMutation, useUpdatePriceBookMutation, useDiscardPriceBookMutation,
  usePublishPriceBookMutation, useIntegrationHealthQuery,
} = billingApi;
