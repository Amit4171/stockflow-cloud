// API calls for the TallyPrime connection screens.

import { api, clean } from '../../services/api';

const one = (_r, _e, arg) => [{ type: 'Integration', id: typeof arg === 'string' ? arg : arg.id }];
const changed = (_r, _e, arg) => ['Integration', { type: 'Integration', id: typeof arg === 'string' ? arg : arg.id }, 'TallyPosting', 'Audit'];

export const tallyApi = api.injectEndpoints({
  endpoints: (build) => ({
    tallyConnections: build.query({ query: () => '/integrations/tally', providesTags: ['Integration'] }),
    tallyConnection: build.query({ query: (id) => `/integrations/tally/${id}`, providesTags: one }),
    createTally: build.mutation({ query: (body) => ({ url: '/integrations/tally', method: 'POST', body }), invalidatesTags: ['Integration', 'Audit'] }),
    updateTally: build.mutation({ query: ({ id, ...body }) => ({ url: `/integrations/tally/${id}`, method: 'PATCH', body }), invalidatesTags: changed }),
    removeTally: build.mutation({ query: (id) => ({ url: `/integrations/tally/${id}`, method: 'DELETE' }), invalidatesTags: ['Integration', 'TallyPosting', 'Audit'] }),
    newTallyPairing: build.mutation({ query: (id) => ({ url: `/integrations/tally/${id}/pairing`, method: 'POST' }), invalidatesTags: changed }),
    revokeTally: build.mutation({ query: (id) => ({ url: `/integrations/tally/${id}/revoke`, method: 'POST' }), invalidatesTags: changed }),
    tallyCommand: build.mutation({ query: ({ id, command }) => ({ url: `/integrations/tally/${id}/commands`, method: 'POST', body: { command } }), invalidatesTags: changed }),
    tallyItemMap: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/tally/${id}/items`, params: clean(params) }), providesTags: ['TallyMapping'] }),
    tallyItems: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/tally/${id}/tally-items`, params: clean(params) }), providesTags: ['TallyMapping'] }),
    setTallyLink: build.mutation({ query: ({ id, ...body }) => ({ url: `/integrations/tally/${id}/items`, method: 'PUT', body }), invalidatesTags: ['TallyMapping', 'TallyPosting', 'TallyStock'] }),
    tallyAutoMatch: build.mutation({ query: (id) => ({ url: `/integrations/tally/${id}/items/auto-match`, method: 'POST' }), invalidatesTags: ['TallyMapping', 'TallyPosting', 'TallyStock'] }),
    tallyStock: build.query({ query: (id) => `/integrations/tally/${id}/stock`, providesTags: ['TallyStock'] }),
    tallyStockCount: build.mutation({ query: ({ id, ...body }) => ({ url: `/integrations/tally/${id}/stock/count`, method: 'POST', body }), invalidatesTags: ['StockImport', 'Integration'] }),
    tallyPostings: build.query({ query: ({ id, ...params }) => ({ url: `/integrations/tally/${id}/postings`, params: clean(params) }), providesTags: ['TallyPosting'] }),
    tallyPosting: build.query({ query: ({ id, postingId }) => `/integrations/tally/${id}/postings/${postingId}`, providesTags: ['TallyPosting'] }),
    collectTally: build.mutation({ query: (id) => ({ url: `/integrations/tally/${id}/postings/collect`, method: 'POST' }), invalidatesTags: ['TallyPosting'] }),
    retryTallyPosting: build.mutation({ query: ({ id, postingId }) => ({ url: `/integrations/tally/${id}/postings/${postingId}/retry`, method: 'POST' }), invalidatesTags: ['TallyPosting', 'Integration'] }),
    skipTallyPosting: build.mutation({ query: ({ id, postingId, reason }) => ({ url: `/integrations/tally/${id}/postings/${postingId}/skip`, method: 'POST', body: { reason } }), invalidatesTags: ['TallyPosting', 'Integration'] }),
  }),
});

export const {
  useTallyConnectionsQuery, useTallyConnectionQuery, useCreateTallyMutation, useUpdateTallyMutation, useRemoveTallyMutation,
  useNewTallyPairingMutation, useRevokeTallyMutation, useTallyCommandMutation, useTallyItemMapQuery, useTallyItemsQuery,
  useSetTallyLinkMutation, useTallyAutoMatchMutation, useTallyStockQuery, useTallyStockCountMutation, useTallyPostingsQuery,
  useTallyPostingQuery, useCollectTallyMutation, useRetryTallyPostingMutation, useSkipTallyPostingMutation,
} = tallyApi;
