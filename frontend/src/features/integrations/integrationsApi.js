// API calls for the Integration Control Centre (all connections) and the
// set-up screens of API connectors. Tally's own screens use tallyApi.js.

import { api, clean } from '../../services/api';

const idOf = (arg) => (typeof arg === 'string' ? arg : arg.id);
const one = (_r, _e, arg) => [{ type: 'Integration', id: idOf(arg) }];
const changed = (_r, _e, arg) => ['Integration', { type: 'Integration', id: idOf(arg) }, 'IntegrationLog', 'Audit'];

export const integrationsApi = api.injectEndpoints({
  endpoints: (build) => ({
    integrationProviders: build.query({ query: () => '/integrations/providers' }),
    integrationOverview: build.query({ query: () => '/integrations', providesTags: ['Integration'] }),
    integration: build.query({ query: (id) => `/integrations/${id}`, providesTags: one }),
    createIntegration: build.mutation({ query: (body) => ({ url: '/integrations', method: 'POST', body }), invalidatesTags: ['Integration', 'Audit'] }),
    updateIntegration: build.mutation({ query: ({ id, ...body }) => ({ url: `/integrations/${id}`, method: 'PATCH', body }), invalidatesTags: (r, e, a) => [...changed(r, e, a), 'IntegrationItems'] }),
    removeIntegration: build.mutation({ query: (id) => ({ url: `/integrations/${id}`, method: 'DELETE' }), invalidatesTags: ['Integration', 'Audit'] }),
    setIntegrationCredentials: build.mutation({ query: ({ id, values }) => ({ url: `/integrations/${id}/credentials`, method: 'PUT', body: { values } }), invalidatesTags: changed }),
    rotateWebhookKey: build.mutation({ query: (id) => ({ url: `/integrations/${id}/webhook-key`, method: 'POST' }), invalidatesTags: changed }),
    runIntegration: build.mutation({
      query: ({ id, task, force }) => ({ url: `/integrations/${id}/run`, method: 'POST', body: { task, ...(force && { force }) } }),
      invalidatesTags: (r, e, a) => [...changed(r, e, a), 'IntegrationItems', 'IntegrationJobs', 'IntegrationSimulator', 'ChannelOrder', 'Inventory'],
    }),
    integrationHistory: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/${id}/history`, params: clean(params) }), providesTags: ['IntegrationLog'] }),
    integrationJobs: build.query({ query: (id) => `/integrations/${id}/jobs`, providesTags: ['IntegrationJobs'] }),
    integrationItemMap: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/${id}/items`, params: clean(params) }), providesTags: ['IntegrationItems'] }),
    integrationExternalItems: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/${id}/external-items`, params: clean(params) }), providesTags: ['IntegrationItems'] }),
    setIntegrationLink: build.mutation({ query: ({ id, ...body }) => ({ url: `/integrations/${id}/items`, method: 'PUT', body }), invalidatesTags: ['IntegrationItems', 'IntegrationJobs'] }),
    integrationAutoMatch: build.mutation({ query: (id) => ({ url: `/integrations/${id}/items/auto-match`, method: 'POST' }), invalidatesTags: ['IntegrationItems', 'IntegrationLog', 'IntegrationJobs'] }),
    integrationWebhooks: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/${id}/webhooks`, params: clean(params) }), providesTags: ['IntegrationWebhook'] }),
    integrationSimulator: build.query({ query: (id) => `/integrations/${id}/simulator`, providesTags: ['IntegrationSimulator'] }),
    simulateIntegration: build.mutation({
      query: ({ id, event }) => ({ url: `/integrations/${id}/simulate`, method: 'POST', body: { event } }),
      invalidatesTags: (r, e, a) => [...changed(r, e, a), 'IntegrationSimulator', 'IntegrationWebhook', 'IntegrationJobs'],
    }),
    // Returns { url } - the browser goes there to approve StockFlow at the provider.
    startIntegrationOAuth: build.mutation({ query: (id) => ({ url: `/integrations/${id}/oauth/start`, method: 'POST' }) }),
    retryIntegrationWebhook: build.mutation({ query: ({ id, inboxId }) => ({ url: `/integrations/${id}/webhooks/${inboxId}/retry`, method: 'POST' }), invalidatesTags: ['IntegrationWebhook', 'IntegrationLog'] }),

    // ---- WhatsApp ----
    whatsAppTemplates: build.query({ query: (id) => `/integrations/${id}/whatsapp/templates`, providesTags: ['WhatsAppTemplate'] }),
    syncWhatsAppTemplates: build.mutation({ query: (id) => ({ url: `/integrations/${id}/whatsapp/templates/sync`, method: 'POST' }), invalidatesTags: ['WhatsAppTemplate', 'IntegrationLog'] }),
    whatsAppMessages: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/${id}/whatsapp/messages`, params: clean(params) }), providesTags: ['WhatsAppMessage'] }),
    sendWhatsApp: build.mutation({ query: ({ id, ...body }) => ({ url: `/integrations/${id}/whatsapp/messages`, method: 'POST', body }), invalidatesTags: ['WhatsAppMessage', 'Audit'] }),
    runWhatsAppAutomations: build.mutation({ query: (id) => ({ url: `/integrations/${id}/whatsapp/run`, method: 'POST' }), invalidatesTags: ['WhatsAppMessage', 'IntegrationLog'] }),
    retryWhatsApp: build.mutation({ query: ({ id, messageId }) => ({ url: `/integrations/${id}/whatsapp/messages/${messageId}/retry`, method: 'POST' }), invalidatesTags: ['WhatsAppMessage', 'IntegrationLog'] }),
    simulateWhatsApp: build.mutation({
      query: ({ id, messageId, event }) => ({ url: `/integrations/${id}/whatsapp/messages/${messageId}/simulate`, method: 'POST', body: { event } }),
      invalidatesTags: ['WhatsAppMessage', 'IntegrationWebhook', 'IntegrationLog', 'Customer', 'Supplier'],
    }),
  }),
});

export const {
  useIntegrationProvidersQuery, useIntegrationOverviewQuery, useIntegrationQuery, useCreateIntegrationMutation, useUpdateIntegrationMutation,
  useRemoveIntegrationMutation, useSetIntegrationCredentialsMutation, useRotateWebhookKeyMutation, useRunIntegrationMutation,
  useIntegrationHistoryQuery, useIntegrationJobsQuery, useIntegrationItemMapQuery, useIntegrationExternalItemsQuery,
  useSetIntegrationLinkMutation, useIntegrationAutoMatchMutation, useIntegrationWebhooksQuery, useRetryIntegrationWebhookMutation,
  useIntegrationSimulatorQuery, useSimulateIntegrationMutation, useStartIntegrationOAuthMutation,
  useWhatsAppTemplatesQuery, useSyncWhatsAppTemplatesMutation, useWhatsAppMessagesQuery, useSendWhatsAppMutation,
  useRunWhatsAppAutomationsMutation, useRetryWhatsAppMutation, useSimulateWhatsAppMutation,
} = integrationsApi;
