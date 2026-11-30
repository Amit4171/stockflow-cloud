// API calls for the Stage 3 stock engine screens: channel orders, stock
// checks (reconciliation), background jobs and company stock rules.

import { api, clean, STOCK_TAGS } from '../../services/api';

const order = (action) => ({ id, ...body }) => ({ url: `/channel-orders/${id}/${action}`, method: 'POST', body });

export const stockEngineApi = api.injectEndpoints({
  endpoints: (build) => ({
    channelOrders: build.query({ query: (params) => ({ url: '/channel-orders', params: clean(params) }), providesTags: ['ChannelOrder'] }),
    createChannelOrder: build.mutation({ query: (body) => ({ url: '/channel-orders', method: 'POST', body }), invalidatesTags: STOCK_TAGS }),
    dispatchChannelOrder: build.mutation({ query: order('dispatch'), invalidatesTags: STOCK_TAGS }),
    cancelChannelOrder: build.mutation({ query: order('cancel'), invalidatesTags: STOCK_TAGS }),
    returnChannelOrder: build.mutation({ query: order('return'), invalidatesTags: STOCK_TAGS }),

    reconciliationRuns: build.query({ query: (params) => ({ url: '/reconciliation', params: clean(params) }), providesTags: ['Reconciliation'] }),
    runReconciliation: build.mutation({ query: (body) => ({ url: '/reconciliation', method: 'POST', body }), invalidatesTags: ['Reconciliation'] }),
    fixReconciliation: build.mutation({ query: (id) => ({ url: `/reconciliation/${id}/fix`, method: 'POST' }), invalidatesTags: STOCK_TAGS }),

    jobs: build.query({ query: (params) => ({ url: '/jobs', params: clean(params) }), providesTags: ['Job'] }),
    retryJob: build.mutation({ query: (id) => ({ url: `/jobs/${id}/retry`, method: 'POST' }), invalidatesTags: ['Job'] }),

    stockPolicy: build.query({ query: () => '/settings/stock-policy', providesTags: ['StockPolicy'] }),
    updateStockPolicy: build.mutation({
      query: (body) => ({ url: '/settings/stock-policy', method: 'PATCH', body }),
      invalidatesTags: ['StockPolicy', 'Sales', ...STOCK_TAGS],
    }),
  }),
});

export const {
  useChannelOrdersQuery, useCreateChannelOrderMutation, useDispatchChannelOrderMutation, useCancelChannelOrderMutation, useReturnChannelOrderMutation,
  useReconciliationRunsQuery, useRunReconciliationMutation, useFixReconciliationMutation,
  useJobsQuery, useRetryJobMutation,
  useStockPolicyQuery, useUpdateStockPolicyMutation,
} = stockEngineApi;
